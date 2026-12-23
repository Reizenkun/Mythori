import { randomUUIDv7 } from 'node:crypto';
import { projectKind } from '@mythori/shared/schemas/project/projects.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  insertTestProject,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { workspaces } from '../../../store/schema/accounts.ts';
import {
  projectImportParts,
  projectLanguages,
  projectMembers,
  projects,
  sourceVersionFiles,
  sourceVersions,
} from '../../../store/schema/project/projects.ts';
import { jobs, runs } from '../../../store/schema/work.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
// No row has it.
const MISSING_UUID = randomUUIDv7();
const FIRST_NUMBER = 1;
// How many rows a filled project has in each table, and how many are left of a deleted one.
const ONE_OF_EACH = {
  projects: 1,
  members: 1,
  languages: 1,
  versions: 1,
  files: 1,
  importParts: 1,
};
const NO_ROWS = { projects: 0, members: 0, languages: 0, versions: 0, files: 0, importParts: 0 };

type Statement = () => PromiseLike<unknown>;

/** A project with one row in each of its tables. */
interface FilledProject {
  projectId: string;
  versionId: string;
}

let testDatabase: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  ({ db, userId, workspaceId } = testDatabase);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

// Each insert below gives only the fields its table requires, and takes others to change.
function insertProject(values: Partial<typeof projects.$inferInsert> = {}) {
  const languages = { sourceLanguage: 'ja', notesLanguage: 'en' };
  const required = { workspaceId, name: '', kind: 'developer_files', createdBy: userId } as const;
  return db.insert(projects).values({ id: randomUUIDv7(), ...required, ...languages, ...values });
}

function newProject(ofWorkspace = workspaceId): Promise<string> {
  return insertTestProject(db, { workspaceId: ofWorkspace, userId });
}

async function newWorkspace(): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(workspaces).values({ id, name: '', ownerId: userId });
  return id;
}

function insertMember(projectId: string, values: Partial<typeof projectMembers.$inferInsert> = {}) {
  return db.insert(projectMembers).values({ projectId, userId, ...values });
}

function insertLanguage(
  projectId: string,
  values: Partial<typeof projectLanguages.$inferInsert> = {},
) {
  const required = { language: 'ko', addedBy: userId };
  return db.insert(projectLanguages).values({ projectId, ...required, ...values });
}

function insertVersion(
  projectId: string,
  values: Partial<typeof sourceVersions.$inferInsert> = {},
) {
  const required = { id: randomUUIDv7(), number: FIRST_NUMBER, writtenBy: userId };
  return db.insert(sourceVersions).values({ projectId, ...required, ...values });
}

async function newVersion(projectId: string): Promise<string> {
  const id = randomUUIDv7();
  await insertVersion(projectId, { id });
  return id;
}

function insertFile(
  projectId: string,
  versionId: string,
  values: Partial<typeof sourceVersionFiles.$inferInsert> = {},
) {
  const required = { path: 'script/first.txt', size: 1, hash: 'hash' };
  return db.insert(sourceVersionFiles).values({ projectId, versionId, ...required, ...values });
}

function insertPart(
  projectId: string,
  values: Partial<typeof projectImportParts.$inferInsert> = {},
) {
  const required = { part: 'lines', format: 1, digest: 'digest', counts: {} } as const;
  return db.insert(projectImportParts).values({ projectId, ...required, ...values });
}

function insertJob(values: Partial<typeof jobs.$inferInsert>) {
  const required = { workspaceId, kind: 'kind', scope: 'scope', status: 'queued' } as const;
  return db.insert(jobs).values({ ...required, ...values });
}

function insertRun(values: Partial<typeof runs.$inferInsert>) {
  const required = { workspaceId, state: 'running', startedBy: userId } as const;
  return db.insert(runs).values({ ...required, ...values });
}

function setCurrentVersion(projectId: string, versionId: string | null) {
  return db
    .update(projects)
    .set({ currentSourceVersionId: versionId })
    .where(eq(projects.id, projectId));
}

function deleteProject(projectId: string) {
  return db.delete(projects).where(eq(projects.id, projectId));
}

/** Makes a project with one row in each of its tables, its version the current one. */
async function filledProject(): Promise<FilledProject> {
  const projectId = await newProject();
  await insertMember(projectId);
  await insertLanguage(projectId);
  await insertPart(projectId);
  const versionId = await newVersion(projectId);
  await insertFile(projectId, versionId);
  await setCurrentVersion(projectId, versionId);
  return { projectId, versionId };
}

/** How many rows each table holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  return {
    projects: await db.$count(projects, eq(projects.id, projectId)),
    members: await db.$count(projectMembers, eq(projectMembers.projectId, projectId)),
    languages: await db.$count(projectLanguages, eq(projectLanguages.projectId, projectId)),
    versions: await db.$count(sourceVersions, eq(sourceVersions.projectId, projectId)),
    files: await db.$count(sourceVersionFiles, eq(sourceVersionFiles.projectId, projectId)),
    importParts: await db.$count(projectImportParts, eq(projectImportParts.projectId, projectId)),
  };
}

describe('the smallest row of each table of a project, and the defaults it gives back', () => {
  test('projects', async () => {
    const [row] = await insertProject().returning();
    expect(row).toEqual({
      id: expect.any(String),
      workspaceId,
      name: '',
      kind: 'developer_files',
      sourceLanguage: 'ja',
      notesLanguage: 'en',
      currentSourceVersionId: null,
      entrySceneId: null,
      importMark: null,
      factsVersion: 0,
      factsCheckedVersion: null,
      factsCheckedAt: null,
      createdBy: userId,
      createdAt: expect.any(Date),
    });
  });

  test('project_members', async () => {
    const projectId = await newProject();
    const [row] = await insertMember(projectId).returning();
    expect(row).toEqual({ projectId, userId, addedAt: expect.any(Date) });
  });

  test('project_languages, whose translation has not started', async () => {
    const projectId = await newProject();
    const [row] = await insertLanguage(projectId).returning();
    const given = { projectId, language: 'ko', addedBy: userId };
    expect(row).toEqual({ ...given, addedAt: expect.any(Date), startedAt: null });
  });

  test('source_versions', async () => {
    const projectId = await newProject();
    const [row] = await insertVersion(projectId).returning();
    expect(row).toEqual({
      id: expect.any(String),
      projectId,
      number: FIRST_NUMBER,
      name: null,
      writtenBy: userId,
      writtenAt: expect.any(Date),
      snapshotTakenAt: null,
    });
  });

  test('source_version_files, whose size may pass what an integer column holds', async () => {
    const projectId = await newProject();
    const versionId = await newVersion(projectId);
    const values = { projectId, versionId, path: 'data.arc', size: 2 ** 40, hash: 'hash' };
    const [row] = await db.insert(sourceVersionFiles).values(values).returning();
    expect(row).toEqual(values);
  });

  test('project_import_parts', async () => {
    const projectId = await newProject();
    const [row] = await insertPart(projectId, { counts: { lines: 2 } }).returning();
    expect(row).toEqual({
      projectId,
      part: 'lines',
      format: 1,
      digest: 'digest',
      baseDigest: null,
      counts: { lines: 2 },
      importedAt: expect.any(Date),
    });
  });
});

describe('a column of words takes the words of its list and no other', () => {
  test('projects.kind', async () => {
    for (const kind of projectKind.options) {
      expect(await sqlState(insertProject({ kind }))).toBe('ok');
    }
    expect(await sqlState(insertProject({ kind: NOT_A_WORD }))).toBe(CHECK_VIOLATION);
  });

  test('project_import_parts.part', async () => {
    const projectId = await newProject();
    expect(await sqlState(insertPart(projectId, { part: 'lines' }))).toBe('ok');
    const facts = insertPart(projectId, { part: 'facts', baseDigest: 'digest' });
    expect(await sqlState(facts)).toBe('ok');
    expect(await sqlState(insertPart(projectId, { part: NOT_A_WORD }))).toBe(CHECK_VIOLATION);
  });
});

describe('a value that means nothing is refused', () => {
  let projectId: string;
  let versionId: string;

  beforeAll(async () => {
    projectId = await newProject();
    versionId = await newVersion(projectId);
  }, TEST_ROWS_TIMEOUT_MS);

  test.each<[string, Statement]>([
    ['projects.facts_version: -1', () => insertProject({ factsVersion: -1 })],
    ['projects.facts_checked_version: -1', () => insertProject({ factsCheckedVersion: -1 })],
    ['source_versions.number: 0', () => insertVersion(projectId, { number: 0 })],
    ['source_version_files.size: -1', () => insertFile(projectId, versionId, { size: -1 })],
    ['source_version_files.path: empty', () => insertFile(projectId, versionId, { path: '' })],
    ['project_import_parts.format: 0', () => insertPart(projectId, { format: 0 })],
    [
      'project_import_parts.base_digest: none for the facts',
      () => insertPart(projectId, { part: 'facts' }),
    ],
    [
      'project_import_parts.base_digest: one for the lines',
      () => insertPart(projectId, { part: 'lines', baseDigest: 'digest' }),
    ],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(CHECK_VIOLATION);
  });

  test('a file of no bytes is taken', async () => {
    const emptyFile = insertFile(projectId, versionId, { path: 'empty.txt', size: 0 });
    expect(await sqlState(emptyFile)).toBe('ok');
  });
});

describe('a key is held by one row of a project, and another project takes the same', () => {
  test.each<[string, (projectId: string) => PromiseLike<unknown>]>([
    ['project_members: the user', (projectId) => insertMember(projectId)],
    ['project_languages: the language', (projectId) => insertLanguage(projectId)],
    ['source_versions: the number', (projectId) => insertVersion(projectId)],
    ['project_import_parts: the part', (projectId) => insertPart(projectId)],
  ])('%s', async (_name, insertInto) => {
    const projectId = await newProject();
    const otherProjectId = await newProject();
    expect(await sqlState(insertInto(projectId))).toBe('ok');
    expect(await sqlState(insertInto(projectId))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(insertInto(otherProjectId))).toBe('ok');
  });

  test('source_version_files: the path, which another version takes too', async () => {
    const projectId = await newProject();
    const versionId = await newVersion(projectId);
    const nextId = randomUUIDv7();
    await insertVersion(projectId, { id: nextId, number: FIRST_NUMBER + 1 });
    expect(await sqlState(insertFile(projectId, versionId))).toBe('ok');
    expect(await sqlState(insertFile(projectId, versionId))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(insertFile(projectId, nextId))).toBe('ok');
  });

  test('projects: the import mark in a workspace, while two projects have none', async () => {
    const importMark = 'imported once';
    expect(await sqlState(insertProject({ importMark }))).toBe('ok');
    expect(await sqlState(insertProject({ importMark }))).toBe(UNIQUE_VIOLATION);
    const otherWorkspace = await newWorkspace();
    expect(await sqlState(insertProject({ importMark, workspaceId: otherWorkspace }))).toBe('ok');
    expect(await sqlState(insertProject())).toBe('ok');
    expect(await sqlState(insertProject())).toBe('ok');
  });
});

describe('a row that names a row that is not there is refused', () => {
  let projectId: string;

  beforeAll(async () => {
    projectId = await newProject();
  }, TEST_ROWS_TIMEOUT_MS);

  test.each<[string, Statement]>([
    ['projects.workspace_id', () => insertProject({ workspaceId: MISSING_UUID })],
    ['projects.created_by', () => insertProject({ createdBy: MISSING_UUID })],
    ['projects.current_source_version_id', () => setCurrentVersion(projectId, MISSING_UUID)],
    ['project_members.project_id', () => insertMember(MISSING_UUID)],
    ['project_members.user_id', () => insertMember(projectId, { userId: MISSING_UUID })],
    ['project_languages.project_id', () => insertLanguage(MISSING_UUID)],
    ['project_languages.added_by', () => insertLanguage(projectId, { addedBy: MISSING_UUID })],
    ['source_versions.project_id', () => insertVersion(MISSING_UUID)],
    ['source_versions.written_by', () => insertVersion(projectId, { writtenBy: MISSING_UUID })],
    ['source_version_files.version_id', () => insertFile(projectId, MISSING_UUID)],
    ['project_import_parts.project_id', () => insertPart(MISSING_UUID)],
    ['jobs.project_id', () => insertJob({ projectId: MISSING_UUID })],
    ['runs.project_id', () => insertRun({ projectId: MISSING_UUID })],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('a row stays inside its workspace and its project', () => {
  test.each([
    ['job', insertJob],
    ['run', insertRun],
  ] as const)(
    "a %s is refused another workspace's project, and takes its own",
    async (_name, insertWork) => {
      const otherProjectId = await newProject(await newWorkspace());
      const ownProjectId = await newProject();
      expect(await sqlState(insertWork({ projectId: otherProjectId }))).toBe(FOREIGN_KEY_VIOLATION);
      expect(await sqlState(insertWork({ projectId: ownProjectId }))).toBe('ok');
    },
  );

  test("a project's current version is refused when it is another project's", async () => {
    const projectId = await newProject();
    const otherVersionId = await newVersion(await newProject());
    const ownVersionId = await newVersion(projectId);
    const toOther = setCurrentVersion(projectId, otherVersionId);
    expect(await sqlState(toOther)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(setCurrentVersion(projectId, ownVersionId))).toBe('ok');
  });

  test("a file is refused another project's version, and takes its own", async () => {
    const projectId = await newProject();
    const otherVersionId = await newVersion(await newProject());
    const ownVersionId = await newVersion(projectId);
    expect(await sqlState(insertFile(projectId, otherVersionId))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(insertFile(projectId, ownVersionId))).toBe('ok');
  });
});

describe('deletes', () => {
  test('a project takes its rows with it, and leaves those of another', async () => {
    const deleted = await filledProject();
    const kept = await filledProject();
    expect(await rowCounts(deleted.projectId)).toEqual(ONE_OF_EACH);
    expect(await sqlState(deleteProject(deleted.projectId))).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual(NO_ROWS);
    expect(await rowCounts(kept.projectId)).toEqual(ONE_OF_EACH);
  });

  test.each([
    ['job', insertJob, jobs],
    ['run', insertRun, runs],
  ] as const)('a project is refused while a %s names it', async (_name, insertWork, table) => {
    const projectId = await newProject();
    await insertWork({ projectId });
    expect(await sqlState(deleteProject(projectId))).toBe(FOREIGN_KEY_VIOLATION);
    await db.delete(table).where(eq(table.projectId, projectId));
    expect(await sqlState(deleteProject(projectId))).toBe('ok');
  });

  test('a version is refused while it is the current one or has files', async () => {
    const { projectId, versionId } = await filledProject();
    const deleteVersion = () => db.delete(sourceVersions).where(eq(sourceVersions.id, versionId));
    expect(await sqlState(deleteVersion())).toBe(FOREIGN_KEY_VIOLATION);
    await setCurrentVersion(projectId, null);
    expect(await sqlState(deleteVersion())).toBe(FOREIGN_KEY_VIOLATION);
    await db.delete(sourceVersionFiles).where(eq(sourceVersionFiles.versionId, versionId));
    expect(await sqlState(deleteVersion())).toBe('ok');
  });
});
