import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { projectLanguages, projects } from '../../../store/schema/project/projects.ts';
import {
  lineTranslations,
  lineTranslationVersions,
} from '../../../store/schema/project/translations.ts';
import { jobs } from '../../../store/schema/work.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';
import { filledProject, LANGUAGE } from './filled-project.ts';

type Filled = Awaited<ReturnType<typeof filledProject>>;
type VersionValues = Partial<typeof lineTranslationVersions.$inferInsert>;

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
// No row has these.
const MISSING_UUID = randomUUIDv7();
const MISSING_ID = 999_999_999;
// A language of one project alone.
const OTHER_LANGUAGE = 'fr';

let testDatabase: TestDatabase;
let db: Database;
let userId: string;
// Two projects no test changes, for the rows that are refused.
let own: Filled;
let other: Filled;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  ({ db, userId } = testDatabase);
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newFilled();
  other = await newFilled();
  await addOtherLanguage(other.projectId);
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function newFilled(): Promise<Filled> {
  return filledProject(db, testDatabase);
}

async function addOtherLanguage(projectId: string): Promise<void> {
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: userId });
}

// Each insert below gives only the fields its table requires, and takes others to change.
function insertTranslation(
  { projectId, lineId }: Filled,
  values: Partial<typeof lineTranslations.$inferInsert> = {},
) {
  const required = { lineId, language: LANGUAGE, currentSeq: 1, lastChangedBy: 'model' } as const;
  return db.insert(lineTranslations).values({ projectId, ...required, ...values });
}

function insertVersion({ projectId, lineId }: Filled, values: VersionValues = {}) {
  const required = { id: randomUUIDv7(), lineId, language: LANGUAGE, seq: 1 };
  const model = { changedBy: 'model' } as const;
  return db.insert(lineTranslationVersions).values({ projectId, ...required, ...model, ...values });
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  test('line_translations', async () => {
    const project = await newFilled();
    const [row] = await insertTranslation(project).returning();
    expect(row).toEqual({
      projectId: project.projectId,
      lineId: project.lineId,
      language: LANGUAGE,
      text: null,
      currentSeq: 1,
      lastChangedBy: 'model',
      sourceRevision: null,
      factsVersion: null,
      updatedAt: expect.any(Date),
    });
  });

  test('line_translation_versions', async () => {
    const project = await newFilled();
    const [row] = await insertVersion(project).returning();
    expect(row).toEqual({
      id: expect.any(String),
      projectId: project.projectId,
      lineId: project.lineId,
      language: LANGUAGE,
      seq: 1,
      text: null,
      changedBy: 'model',
      authorId: null,
      modelId: null,
      jobId: null,
      reason: null,
      sourceRevision: null,
      factsVersion: null,
      createdAt: expect.any(Date),
    });
  });
});

describe('who changed a translation', () => {
  test('a word outside the list is refused', async () => {
    const translation = insertTranslation(own, { lastChangedBy: NOT_A_WORD });
    expect(await sqlState(translation)).toBe(CHECK_VIOLATION);
    // With an author, as every word but the model's has: only the list can refuse it.
    const version = insertVersion(own, { changedBy: NOT_A_WORD, authorId: userId });
    expect(await sqlState(version)).toBe(CHECK_VIOLATION);
  });

  test("a model's version has no author, and the other two have one", async () => {
    const authorId = userId;
    const refused: VersionValues[] = [
      { changedBy: 'model', authorId },
      { changedBy: 'human' },
      { changedBy: 'on_human_word' },
    ];
    for (const values of refused) {
      expect(await sqlState(insertVersion(own, values))).toBe(CHECK_VIOLATION);
    }
    const project = await newFilled();
    const taken: VersionValues[] = [
      { seq: 1, changedBy: 'model' },
      { seq: 2, changedBy: 'human', authorId },
      { seq: 3, changedBy: 'on_human_word', authorId },
    ];
    for (const values of taken) {
      expect(await sqlState(insertVersion(project, values))).toBe('ok');
    }
  });
});

describe('a number has a least value: one below it is refused, and it is taken', () => {
  test.each<[string, number, (project: Filled, value: number) => PromiseLike<unknown>]>([
    [
      'line_translations.current_seq',
      1,
      (project, currentSeq) => insertTranslation(project, { currentSeq }),
    ],
    [
      'line_translations.source_revision',
      1,
      (project, sourceRevision) => insertTranslation(project, { sourceRevision }),
    ],
    ['line_translation_versions.seq', 1, (project, seq) => insertVersion(project, { seq })],
    [
      'line_translation_versions.source_revision',
      1,
      (project, sourceRevision) => insertVersion(project, { sourceRevision }),
    ],
    [
      'line_translations.facts_version',
      0,
      (project, factsVersion) => insertTranslation(project, { factsVersion }),
    ],
    [
      'line_translation_versions.facts_version',
      0,
      (project, factsVersion) => insertVersion(project, { factsVersion }),
    ],
  ])('%s: %d', async (_name, least, insertWith) => {
    const project = await newFilled();
    expect(await sqlState(insertWith(project, least - 1))).toBe(CHECK_VIOLATION);
    expect(await sqlState(insertWith(project, least))).toBe('ok');
  });
});

describe('a key is held by one row, and another language takes the same', () => {
  test.each<[string, (project: Filled, language: string) => PromiseLike<unknown>]>([
    [
      'line_translations: the line',
      (project, language) => insertTranslation(project, { language }),
    ],
    [
      "line_translation_versions: the number among the line's versions",
      (project, language) => insertVersion(project, { language }),
    ],
  ])('%s', async (_name, insertInto) => {
    const project = await newFilled();
    await addOtherLanguage(project.projectId);
    expect(await sqlState(insertInto(project, LANGUAGE))).toBe('ok');
    expect(await sqlState(insertInto(project, LANGUAGE))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(insertInto(project, OTHER_LANGUAGE))).toBe('ok');
  });
});

describe('a row that names a row it may not is refused', () => {
  test.each<[string, () => PromiseLike<unknown>]>([
    [
      "line_translations.line_id: another project's",
      () => insertTranslation(own, { lineId: other.lineId }),
    ],
    [
      "line_translations.language: another project's",
      () => insertTranslation(own, { language: OTHER_LANGUAGE }),
    ],
    [
      "line_translation_versions.line_id: another project's",
      () => insertVersion(own, { lineId: other.lineId }),
    ],
    [
      "line_translation_versions.language: another project's",
      () => insertVersion(own, { language: OTHER_LANGUAGE }),
    ],
    [
      'line_translation_versions.author_id: no such user',
      () => insertVersion(own, { changedBy: 'human', authorId: MISSING_UUID }),
    ],
    [
      'line_translation_versions.job_id: no such job',
      () => insertVersion(own, { jobId: MISSING_ID }),
    ],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('deletes', () => {
  test('a version outlives the job that wrote it, and names none after', async () => {
    const { workspaceId } = testDatabase;
    const project = await newFilled();
    const [job] = await db
      .insert(jobs)
      .values({ workspaceId, kind: 'translate', scope: project.lineId, status: 'done' })
      .returning({ id: jobs.id });
    const jobId = job?.id ?? MISSING_ID;
    await insertVersion(project, { jobId, text: 'text' });
    await db.delete(jobs).where(eq(jobs.id, jobId));
    const left = await db
      .select({ jobId: lineTranslationVersions.jobId, text: lineTranslationVersions.text })
      .from(lineTranslationVersions)
      .where(eq(lineTranslationVersions.lineId, project.lineId));
    expect(left).toEqual([{ jobId: null, text: 'text' }]);
  });

  test('a project takes its translations with it, and leaves those of another', async () => {
    const deleted = await newFilled();
    const kept = await newFilled();
    for (const project of [deleted, kept]) {
      await insertTranslation(project);
      await insertVersion(project);
    }
    const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
    expect(await sqlState(deletion)).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual({ translations: 0, versions: 0 });
    expect(await rowCounts(kept.projectId)).toEqual({ translations: 1, versions: 1 });
  });
});

/** How many rows each table of this file holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  const ofTranslations = eq(lineTranslations.projectId, projectId);
  const ofVersions = eq(lineTranslationVersions.projectId, projectId);
  return {
    translations: await db.$count(lineTranslations, ofTranslations),
    versions: await db.$count(lineTranslationVersions, ofVersions),
  };
}
