import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { writeTranslation } from '../../store/translation.ts';
import type { TranslationWrite, VersionSource } from '../../types/translation.ts';
import {
  expectWritten,
  FACTS_VERSION,
  LANGUAGE,
  modelWrite,
  newLine,
  newLineProject,
  rowsOf,
  SOURCE_REVISION,
  seedVersions,
} from './line-rows.ts';

// The paths by which a line's translation is written, those of parts still to come among them. All
// go through one write, which knows a path by its source alone.

/** The facts version the paths' sources name: another one than the project has. */
const GIVEN_FACTS_VERSION = FACTS_VERSION - 3;
const MODEL_ID = 'vendor/model-of-the-path';

/** The human and the job a source names. */
interface Named {
  authorId: string;
  jobId: number;
}

type SourceOf = (named: Named) => VersionSource;

const byModel: SourceOf = ({ jobId }) => ({
  changedBy: 'model',
  modelId: MODEL_ID,
  jobId,
  factsVersion: GIVEN_FACTS_VERSION,
});

const byHuman: SourceOf = ({ authorId }) => ({ changedBy: 'human', authorId });

/** The program on the human's word, without his consent to replace a human's line. */
function onWord(made: { isByModel: boolean; isInJob: boolean }): SourceOf {
  return ({ authorId, jobId }) => ({
    changedBy: 'on_human_word',
    authorId,
    modelId: made.isByModel ? MODEL_ID : null,
    jobId: made.isInJob ? jobId : null,
    factsVersion: GIVEN_FACTS_VERSION,
    replacesHumanLine: false,
  });
}

const byAssistant = onWord({ isByModel: true, isInJob: true });

const MODELS_PATHS: [string, SourceOf][] = [
  ['a translation', byModel],
  ['a repeated translation', byModel],
  ['an edit on a remark of the check', byModel],
];
const WORDS_PATHS: [string, SourceOf][] = [
  ["the assistant's edit", byAssistant],
  ['an accepted suggestion', onWord({ isByModel: true, isInJob: false })],
  ['a bulk action', onWord({ isByModel: false, isInJob: false })],
];
const HUMANS_PATHS: [string, SourceOf][] = [["the human's own edit", byHuman]];
const PATHS = [...MODELS_PATHS, ...WORDS_PATHS, ...HUMANS_PATHS];

/** Whose last change a line has that a human answers for. */
const HUMANS_CHANGES = ['human', 'on_human_word'] as const;

let database: TestDatabase;
let project: Awaited<ReturnType<typeof newLineProject>>;

beforeAll(async () => {
  database = await openTestDatabase();
  project = await newLineProject(database, database.workspaceId);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A line whose translation had two versions, a model's and one by the source named. */
async function lineLastChangedBy(changedBy: ChangedBy, text?: null): Promise<string> {
  const lineId = await newLine(database.db, project);
  const line = { projectId: project.projectId, lineId, language: LANGUAGE };
  await seedVersions(database, line, [{ changedBy: 'model' }, { changedBy, text }]);
  return lineId;
}

/** The path's write over the version `seq` of the line's translation; null: it saw none. */
function writeBy(
  sourceOf: SourceOf,
  lineId: string,
  seq: number | null,
  values: Partial<TranslationWrite> = {},
): TranslationWrite {
  const source = sourceOf({ authorId: database.userId, jobId: project.jobId });
  return modelWrite(project, lineId, seq, { source, ...values });
}

/** The path with the human's consent to replace a line he, or the program on his word, changed. */
function withConsent(sourceOf: SourceOf): SourceOf {
  return (named) => ({ ...sourceOf(named), replacesHumanLine: true }) as VersionSource;
}

async function written(write: TranslationWrite, seq: number): Promise<void> {
  const { db } = database;
  const before = await rowsOf(db, write.lineId);
  const { sceneId } = project;
  expect(await writeTranslation(db, write)).toEqual({ kind: 'written', seq, sceneId });
  expectWritten(before, await rowsOf(db, write.lineId), write, seq);
}

async function refused(write: TranslationWrite, reason: string): Promise<void> {
  const { db } = database;
  const before = await rowsOf(db, write.lineId);
  expect(await writeTranslation(db, write)).toEqual({ kind: 'refused', reason });
  expect(await rowsOf(db, write.lineId)).toEqual(before);
}

describe.each(PATHS)('%s', (_, sourceOf) => {
  test('writes a line with no translation and one a model translated, as its source', async () => {
    await written(writeBy(sourceOf, await newLine(database.db, project), null), 1);
    await written(writeBy(sourceOf, await lineLastChangedBy('model'), 2), 3);
  });

  test('writes nothing over a translation it was not made from', async () => {
    const lineId = await lineLastChangedBy('model');
    for (const seq of [null, 1, 3]) {
      await refused(writeBy(sourceOf, lineId, seq), 'stale');
    }
  });

  test('writes nothing made from another original', async () => {
    const lineId = await lineLastChangedBy('model');
    const expected = { seq: 2, sourceRevision: SOURCE_REVISION - 1 };
    await refused(writeBy(sourceOf, lineId, 2, { expected }), 'original_changed');
  });
});

describe.each([...MODELS_PATHS, ...WORDS_PATHS])('%s without a consent', (_, sourceOf) => {
  test.each(HUMANS_CHANGES)('leaves a line last changed by: %s', async (changedBy) => {
    const lineId = await lineLastChangedBy(changedBy);
    // The version it saw makes no difference: the human is told of first.
    for (const seq of [2, 1, null]) {
      await refused(writeBy(sourceOf, lineId, seq), 'human_line');
    }
    await refused(writeBy(sourceOf, await lineLastChangedBy(changedBy, null), 2), 'human_line');
  });
});

describe.each([
  ...WORDS_PATHS.map(([path, sourceOf]): [string, SourceOf] => [
    `${path} with his consent`,
    withConsent(sourceOf),
  ]),
  ...HUMANS_PATHS,
])('%s', (_, sourceOf) => {
  test.each(HUMANS_CHANGES)('replaces a line last changed by: %s', async (changedBy) => {
    await written(writeBy(sourceOf, await lineLastChangedBy(changedBy), 2), 3);
    await written(writeBy(sourceOf, await lineLastChangedBy(changedBy, null), 2), 3);
  });

  test.each(HUMANS_CHANGES)(
    'leaves one it was not made from, last changed by: %s',
    async (changedBy) => {
      const lineId = await lineLastChangedBy(changedBy);
      for (const seq of [null, 1, 3]) {
        await refused(writeBy(sourceOf, lineId, seq), 'stale');
      }
    },
  );
});

test("a write on a human's word names him, its model, its job and its own version of the facts", async () => {
  const { db, userId } = database;
  const lineId = await newLine(db, project);
  const factsVersion = 2;
  const made = { authorId: userId, modelId: 'vendor/asked', jobId: project.jobId, factsVersion };
  const source = { changedBy: 'on_human_word', ...made, replacesHumanLine: false } as const;
  const write = modelWrite(project, lineId, null, { source });
  expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written' });
  const { versions, translations } = await rowsOf(db, lineId);
  expect(versions).toMatchObject([{ changedBy: 'on_human_word', ...made }]);
  expect(translations).toMatchObject([{ lastChangedBy: 'on_human_word', factsVersion }]);
});

test('the consent is of one write: the line it wrote is a human line for the next', async () => {
  const lineId = await lineLastChangedBy('human');
  await written(writeBy(withConsent(byAssistant), lineId, 2), 3);
  await refused(writeBy(byAssistant, lineId, 3), 'human_line');
  await refused(writeBy(byModel, lineId, 3), 'human_line');
});
