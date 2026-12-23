import type { LineIssue, LineIssueCode } from '@mythori/shared/types/project/projects-api.ts';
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

type Project = Awaited<ReturnType<typeof newLineProject>>;

/** The originals' languages of two projects into Korean, each with a text that keeps a word of it. */
const PAIRS = [
  { sourceLanguage: 'ja', left: '집에 帰る', found: '帰' },
  { sourceLanguage: 'ru', left: '집에 иду', found: 'и' },
] as const;

const MARK: LineIssue = { code: 'line.request_mark', found: '2. [dialogue]' };

let database: TestDatabase;
let project: Project;
/** The project of each pair, by the language of its original. */
const projects = new Map<string, Project>();

beforeAll(async () => {
  database = await openTestDatabase();
  for (const { sourceLanguage } of PAIRS) {
    const made = await newLineProject(database, database.workspaceId, sourceLanguage);
    projects.set(sourceLanguage, made);
  }
  project = projectOf('ja');
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function projectOf(sourceLanguage: string): Project {
  const found = projects.get(sourceLanguage);
  if (found === undefined) {
    throw new Error(`no project has an original in ${sourceLanguage}`);
  }
  return found;
}

/** A line whose translation had two versions, a model's and one by the source named. */
async function lineLastChangedBy(
  changedBy: ChangedBy,
  text?: string | null,
  of: Project = project,
): Promise<string> {
  const lineId = await newLine(database.db, of);
  const line = { projectId: of.projectId, lineId, language: LANGUAGE };
  await seedVersions(database, line, [{ changedBy: 'model' }, { changedBy, text }]);
  return lineId;
}

/** The path's write over the version `seq` of the line's translation; null: it saw none. */
function writeBy(
  sourceOf: SourceOf,
  lineId: string,
  seq: number | null,
  values: Partial<TranslationWrite> = {},
  of: Project = project,
): TranslationWrite {
  const source = sourceOf({ authorId: database.userId, jobId: of.jobId });
  return modelWrite(of, lineId, seq, { source, ...values });
}

/** The path with the human's consent to replace a line he, or the program on his word, changed. */
function withConsent(sourceOf: SourceOf): SourceOf {
  return (named) => ({ ...sourceOf(named), replacesHumanLine: true }) as VersionSource;
}

async function written(write: TranslationWrite, seq: number): Promise<void> {
  const { db } = database;
  const before = await rowsOf(db, write.lineId);
  expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written', seq });
  expectWritten(before, await rowsOf(db, write.lineId), write, seq);
}

async function refused(
  write: TranslationWrite,
  reason: string,
  issues?: readonly LineIssue[],
): Promise<void> {
  const { db } = database;
  const before = await rowsOf(db, write.lineId);
  const refusal = { kind: 'refused', reason, ...(issues && { issues }) };
  expect(await writeTranslation(db, write)).toEqual(refusal);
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

describe.each(PATHS)('%s, by the checks', (_, sourceOf) => {
  test.each(PAIRS)(
    'writes no letter of a $sourceLanguage original, no mark of the request and not both',
    async ({ sourceLanguage, left, found }) => {
      const of = projectOf(sourceLanguage);
      const lineId = await lineLastChangedBy('model', undefined, of);
      const letter: LineIssue = { code: 'line.source_left', found };
      const rows: [string, LineIssue[]][] = [
        [left, [letter]],
        ['2. [dialogue] 집에 간다', [MARK]],
        [`2. [dialogue] ${left}`, [letter, MARK]],
      ];
      for (const [text, issues] of rows) {
        await refused(writeBy(sourceOf, lineId, 2, { text }, of), 'checks_refused', issues);
      }
      const untranslated = await newLine(database.db, of);
      const first = writeBy(sourceOf, untranslated, null, { text: left }, of);
      await refused(first, 'checks_refused', [letter]);
    },
  );

  test('tells of an old translation and of another original before the text', async () => {
    const [{ left: text }] = PAIRS;
    const lineId = await lineLastChangedBy('model');
    await refused(writeBy(sourceOf, lineId, 1, { text }), 'stale');
    const expected = { seq: 2, sourceRevision: SOURCE_REVISION - 1 };
    await refused(writeBy(sourceOf, lineId, 2, { text, expected }), 'original_changed');
  });

  test('replaces a text that holds what the checks refuse by a clean one', async () => {
    const [{ left }] = PAIRS;
    const lineId = await lineLastChangedBy('model', left);
    await written(writeBy(sourceOf, lineId, 2, { text: '집에 간다' }), 3);
  });
});

test.each([...MODELS_PATHS, ...WORDS_PATHS])(
  "%s without a consent is told of the human's line before the text",
  async (_, sourceOf) => {
    const [{ left: text }] = PAIRS;
    await refused(writeBy(sourceOf, await lineLastChangedBy('human'), 2, { text }), 'human_line');
  },
);

test.each(WORDS_PATHS)(
  "%s with his consent leaves the human's line where the checks refuse the text",
  async (_, sourceOf) => {
    const [{ left: text, found }] = PAIRS;
    const issues: LineIssue[] = [{ code: 'line.source_left', found }];
    for (const changedBy of HUMANS_CHANGES) {
      const lineId = await lineLastChangedBy(changedBy);
      const write = writeBy(withConsent(sourceOf), lineId, 2, { text });
      await refused(write, 'checks_refused', issues);
    }
  },
);

test("the languages are the project's own: what one original leaves is a clean text in another", async () => {
  const [japanese, russian] = PAIRS;
  for (const [{ sourceLanguage }, { left: text }] of [
    [japanese, russian],
    [russian, japanese],
  ] as const) {
    const of = projectOf(sourceLanguage);
    const lineId = await lineLastChangedBy('model', undefined, of);
    await written(writeBy(byModel, lineId, 2, { text }, of), 3);
  }
});

test("a mark the line's own original opens with is written", async () => {
  const lineId = await newLine(database.db, project, { source: '[system] 起動' });
  await written(writeBy(byModel, lineId, null, { text: '[system] 시작' }), 1);
});

test("a token of the line in the original's letters is written, and only where the line lists it", async () => {
  const source = 'おはよう、[主人公]。';
  const text = '안녕, [主人公].';
  const lineId = await newLine(database.db, project, { source, tokens: ['[主人公]'] });
  await written(writeBy(byModel, lineId, null, { text }), 1);
  const unlisted = await newLine(database.db, project, { source });
  const issues: LineIssue[] = [{ code: 'line.source_left', found: '主' }];
  await refused(writeBy(byModel, unlisted, null, { text }), 'checks_refused', issues);
});

test('a model writes a text of marks alone, the long-vowel mark of kana among them', async () => {
  const lineId = await newLine(database.db, project);
  await written(writeBy(byModel, lineId, null, { text: 'ー'.repeat(8) }), 1);
});

describe('a human keeps his own text against the checks he names', () => {
  const [{ left, found }] = PAIRS;
  const both = `2. [dialogue] ${left}`;
  const letter: LineIssue = { code: 'line.source_left', found };

  function typed(lineId: string, text: string, keptAgainst: LineIssueCode[]): TranslationWrite {
    const source = { changedBy: 'human', authorId: database.userId, keptAgainst } as const;
    return modelWrite(project, lineId, 2, { text, source });
  }

  test.each<[string, string, LineIssueCode[]]>([
    ['the one that refused it', left, ['line.source_left']],
    ['both that refused it', both, ['line.request_mark', 'line.source_left']],
    ['one that found nothing', '집에 간다', ['line.source_left']],
  ])('and it is written as typed: %s', async (_, text, keptAgainst) => {
    await written(typed(await lineLastChangedBy('model'), text, keptAgainst), 3);
  });

  test.each<[string, string, LineIssueCode[], LineIssue[]]>([
    ['none is named', both, [], [letter, MARK]],
    ['another one is named', left, ['line.request_mark'], [letter]],
    ['one of the two is named', both, ['line.source_left'], [MARK]],
  ])('and is told of the others: %s', async (_, text, keptAgainst, issues) => {
    const lineId = await lineLastChangedBy('model');
    await refused(typed(lineId, text, keptAgainst), 'checks_refused', issues);
  });

  test('also where the letters are right and code cannot tell it', async () => {
    const text = '이야기(物語)가 시작된다';
    const lineId = await lineLastChangedBy('model');
    const issues: LineIssue[] = [{ code: 'line.source_left', found: '物' }];
    await refused(typed(lineId, text, []), 'checks_refused', issues);
    await written(typed(lineId, text, ['line.source_left']), 3);
  });
});
