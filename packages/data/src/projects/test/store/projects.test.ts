import { randomUUIDv7 } from 'node:crypto';
import { projectKind } from '@mythori/shared/schemas/project/projects.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  projectLanguages,
  projectMembers,
  projects,
  sourceVersions,
  workspaces,
} from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  insertTestProject,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { createProject, createProjectIn, listProjects, readProject } from '../../store/projects.ts';
import type { NewProject, ProjectView } from '../../types/projects.ts';

/** PostgreSQL's code for a row whose key another row already holds. */
const UNIQUE_VIOLATION = '23505';
// Letters of several scripts, one of them outside the first plane.
const NAME = 'Повесть 物語 이야기 𠮷';

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A workspace of the test's own, in which it finds only the projects it made. */
async function newWorkspace(): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(workspaces).values({ id, name: '', ownerId: userId });
  return id;
}

function aProject(values: Partial<NewProject> = {}): NewProject {
  return {
    workspaceId,
    createdBy: userId,
    name: NAME,
    kind: 'developer_files',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    targetLanguages: ['ko'],
    ...values,
  };
}

/** The project as made; a refused one is an error. */
async function created(project: NewProject): Promise<ProjectView> {
  const outcome = await createProject(db, project);
  if (outcome.kind === 'refused') {
    throw new Error(`the project was refused: ${outcome.reason}`);
  }
  return outcome.project;
}

describe('createProject', () => {
  test('writes the project, its creator as a member, its languages and its first version', async () => {
    const targetLanguages = ['pt-BR', 'zh-Hans', 'ru'];
    const project = await created(aProject({ targetLanguages }));
    const { id, currentSourceVersionId: versionId } = project;
    expect(project).toEqual({
      id: expect.any(String),
      name: NAME,
      kind: 'developer_files',
      sourceLanguage: 'ja',
      notesLanguage: 'en',
      targetLanguages: ['pt-BR', 'ru', 'zh-Hans'],
      currentSourceVersionId: expect.any(String),
      factsVersion: 0,
      createdAt: expect.any(Date),
    });
    expect(await db.select().from(projects).where(eq(projects.id, id))).toMatchObject([
      { workspaceId, name: NAME, createdBy: userId, importMark: null },
    ]);
    const members = db.select().from(projectMembers).where(eq(projectMembers.projectId, id));
    expect(await members).toEqual([{ projectId: id, userId, addedAt: expect.any(Date) }]);
    const languages = await db
      .select()
      .from(projectLanguages)
      .where(eq(projectLanguages.projectId, id))
      .orderBy(projectLanguages.language);
    const added = { projectId: id, addedBy: userId, addedAt: expect.any(Date), startedAt: null };
    expect(languages).toEqual([
      { ...added, language: 'pt-BR' },
      { ...added, language: 'ru' },
      { ...added, language: 'zh-Hans' },
    ]);
    const versions = db.select().from(sourceVersions).where(eq(sourceVersions.projectId, id));
    expect(await versions).toEqual([
      {
        id: versionId,
        projectId: id,
        number: 1,
        name: null,
        writtenBy: userId,
        writtenAt: expect.any(Date),
        snapshotTakenAt: null,
      },
    ]);
  });

  test.each(projectKind.options)(
    'makes a project of the kind %s with one language',
    async (kind) => {
      expect(await created(aProject({ kind }))).toMatchObject({ kind, targetLanguages: ['ko'] });
    },
  );

  test('keeps every language in its canonical form', async () => {
    const project = await created(
      aProject({ sourceLanguage: 'JPN', notesLanguage: 'EN-us', targetLanguages: ['iw', 'pt-br'] }),
    );
    expect(project).toMatchObject({
      sourceLanguage: 'ja',
      notesLanguage: 'en-US',
      targetLanguages: ['he', 'pt-BR'],
    });
  });

  test.each<[string, string, Partial<NewProject>]>([
    ['no language to translate into', 'no_target_language', { targetLanguages: [] }],
    ['its source among the targets', 'target_is_source', { targetLanguages: ['ko', 'ja'] }],
    ['its source under another spelling', 'target_is_source', { targetLanguages: ['jpn'] }],
    ['a language twice', 'language_repeated', { targetLanguages: ['ru', 'ko', 'ru'] }],
    ['a language in two spellings', 'language_repeated', { targetLanguages: ['iw', 'he'] }],
    [
      'two languages for a game',
      'game_has_one_language',
      { kind: 'game_extraction', targetLanguages: ['ko', 'ru'] },
    ],
  ])('refuses a project with %s, and writes nothing', async (_, reason, values) => {
    const ownWorkspace = await newWorkspace();
    const outcome = await createProject(db, aProject({ workspaceId: ownWorkspace, ...values }));
    expect(outcome).toEqual({ kind: 'refused', reason });
    expect(await db.$count(projects, eq(projects.workspaceId, ownWorkspace))).toBe(0);
  });

  test.each<[string, Partial<NewProject>, string]>([
    ['an empty name', { name: '' }, 'the name of the project'],
    ['a blank name', { name: ' \u3000\n' }, 'the name of the project'],
    ['a name with a null character', { name: 'a\u0000b' }, 'the name of the project'],
    ['a name with half of a surrogate pair', { name: 'a\ud842' }, 'the name of the project'],
    ['a source that is no tag', { sourceLanguage: 'ja_JP' }, 'the source language'],
    ['a notes language that is no tag', { notesLanguage: '' }, 'the notes language'],
    ['a target that is no tag', { targetLanguages: ['ko', 'x-own'] }, 'a target language'],
  ])('throws for %s before the database is asked', async (_, values, field) => {
    const asked = vi.spyOn(db, 'transaction');
    try {
      const creating = createProject(db, aProject(values));
      await expect(creating).rejects.toThrow(TypeError);
      await expect(creating).rejects.toThrow(field);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });

  test('makes the project as it was given, though the caller changes it meanwhile', async () => {
    const project = aProject({ targetLanguages: ['ko'] });
    const creating = createProject(db, project);
    project.name = 'changed';
    project.workspaceId = randomUUIDv7();
    project.targetLanguages.push('ru');
    expect(await creating).toMatchObject({
      kind: 'created',
      project: { name: NAME, targetLanguages: ['ko'] },
    });
  });
});

describe('createProjectIn', () => {
  test("keeps the import's id and mark, though the caller changes what it gave meanwhile", async () => {
    const id = randomUUIDv7();
    const origin = { id, importMark: 'mark of its own' };
    const project = aProject();
    const outcome = await db.transaction(async (transaction) => {
      const creating = createProjectIn(transaction, project, origin);
      origin.id = randomUUIDv7();
      origin.importMark = 'changed';
      project.name = 'changed';
      project.targetLanguages.push('ru');
      return await creating;
    });
    expect(outcome).toMatchObject({
      kind: 'created',
      project: { id, name: NAME, targetLanguages: ['ko'] },
    });
    const [row] = await db.select().from(projects).where(eq(projects.id, id));
    expect(row?.importMark).toBe('mark of its own');
  });

  test("leaves nothing when the caller's transaction is rolled back", async () => {
    const id = randomUUIDv7();
    const reason = new Error('the caller gave up');
    const making = db.transaction(async (transaction) => {
      await createProjectIn(transaction, aProject(), { id, importMark: 'rolled back' });
      throw reason;
    });
    await expect(making).rejects.toBe(reason);
    expect(await readProject(db, workspaceId, id)).toBeNull();
  });

  test('a refusal leaves the transaction usable', async () => {
    const outcomes = await db.transaction(async (transaction) => [
      await createProjectIn(transaction, aProject({ targetLanguages: [] })),
      await createProjectIn(transaction, aProject()),
    ]);
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['refused', 'created']);
  });

  test('a mark the workspace has already fails with the constraint named, and another workspace takes it', async () => {
    const importMark = 'imported twice';
    const importInto = (intoWorkspace: string, id: string) =>
      db.transaction((transaction) =>
        createProjectIn(transaction, aProject({ workspaceId: intoWorkspace }), { id, importMark }),
      );
    await importInto(workspaceId, randomUUIDv7());
    const secondId = randomUUIDv7();
    await expect(importInto(workspaceId, secondId)).rejects.toMatchObject({
      cause: {
        code: UNIQUE_VIOLATION,
        constraint: 'projects_workspace_id_import_mark_unique',
      },
    });
    expect(await readProject(db, workspaceId, secondId)).toBeNull();
    const elsewhere = await importInto(await newWorkspace(), secondId);
    expect(elsewhere).toMatchObject({ kind: 'created', project: { id: secondId } });
  });
});

describe('readProject', () => {
  test('gives the project as its making gave it', async () => {
    const project = await created(aProject({ targetLanguages: ['ru', 'ko'] }));
    expect(await readProject(db, workspaceId, project.id)).toEqual(project);
  });

  test('gives a project with no language and no version', async () => {
    const id = await insertTestProject(db, { workspaceId, userId });
    expect(await readProject(db, workspaceId, id)).toMatchObject({
      id,
      targetLanguages: [],
      currentSourceVersionId: null,
    });
  });

  test('gives the version of its facts as it stands', async () => {
    const { id } = await created(aProject());
    await db.update(projects).set({ factsVersion: 3 }).where(eq(projects.id, id));
    expect(await readProject(db, workspaceId, id)).toMatchObject({ id, factsVersion: 3 });
  });

  test("reads neither another workspace's project nor one that is not there", async () => {
    const theirs = await created(aProject({ workspaceId: await newWorkspace() }));
    expect(await readProject(db, workspaceId, theirs.id)).toBeNull();
    expect(await readProject(db, workspaceId, randomUUIDv7())).toBeNull();
  });
});

describe('listProjects', () => {
  test("gives the workspace's own projects in the order they were made", async () => {
    const ownWorkspace = await newWorkspace();
    const first = await created(
      aProject({ workspaceId: ownWorkspace, targetLanguages: ['ru', 'ko'] }),
    );
    const second = await created(aProject({ workspaceId: ownWorkspace, kind: 'game_extraction' }));
    await created(aProject());
    const common = { name: NAME, sourceLanguage: 'ja' };
    expect(await listProjects(db, ownWorkspace)).toEqual([
      {
        ...common,
        id: first.id,
        kind: 'developer_files',
        targetLanguages: ['ko', 'ru'],
        createdAt: first.createdAt,
      },
      {
        ...common,
        id: second.id,
        kind: 'game_extraction',
        targetLanguages: ['ko'],
        createdAt: second.createdAt,
      },
    ]);
  });

  test('gives nothing for a workspace with no project', async () => {
    expect(await listProjects(db, await newWorkspace())).toEqual([]);
  });
});
