import { randomUUIDv7 } from 'node:crypto';
import { MISSED_AT_LIMIT } from '@mythori/shared/contract/projects-api.ts';
import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  lines as linesTable,
  lineTranslations,
  lineTranslationVersions,
  projects,
} from '../../../database/index.ts';
import { changeFact, createFactsIn } from '../../../facts/index.ts';
import type { ErrorClass } from '../../../model-layer/index.ts';
import { replacePromptNames } from '../../../prompt-names/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import type { TestLine } from '../../../test-project/index.ts';
import { NO_PROGRESS } from '../../tools/scene-progress.ts';
import { CHUNK_LINES } from '../../tools/scene-request.ts';
import { answerTo, answerWith, MODEL_ID, sceneWork, textOf } from '../scene-work.ts';

/** What the job spent, as the stand-in of the calls sums it. */
const usageOf = (calls: number) => ({ modelId: MODEL_ID, calls });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** Lines nobody translated, with the sources `line 1`, `line 2` and so on. */
function newLines(count: number): TestLine[] {
  return Array.from({ length: count }, () => ({}));
}

type Work = Awaited<ReturnType<typeof sceneWork>>;

/** The current text of each line, null for a line without one. */
async function textsOf(work: Work): Promise<(string | null)[]> {
  const lines = await work.lines();
  return lines.map(({ translation }) => translation?.text ?? null);
}

/**
 * The facts version of each line's translation, in the scene's order, as each table keeps it: the
 * latest one of several.
 */
async function factsVersionsOf(work: Work): Promise<(number | null | undefined)[][]> {
  const kept: (number | null | undefined)[][] = [];
  for (const table of [lineTranslations, lineTranslationVersions]) {
    const rows = await database.db
      .select({ lineId: table.lineId, factsVersion: table.factsVersion })
      .from(table)
      .where(inArray(table.lineId, work.lineIds))
      .orderBy(asc(table.factsVersion));
    const versions = new Map(rows.map(({ lineId, factsVersion }) => [lineId, factsVersion]));
    kept.push(work.lineIds.map((lineId) => versions.get(lineId)));
  }
  return kept;
}

/** The texts the stand-in gives the lines at the positions from `from` up to `to`. */
function textsFor(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => textOf(`line ${from + index + 1}`));
}

function numbersFrom(first: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => first + index);
}

function failedAs(errorClass: ErrorClass) {
  return { kind: 'failed', classified: { errorClass, detail: 'a detail' } } as const;
}

type Rows = Parameters<typeof answerTo>[0];

/** The numbers of the first and the last line asked for, as their sources tell them: `81-120`. */
function rangeOf(rows: Rows): string {
  const numbers = rows.map(({ source }) => source.replace('line ', ''));
  return `${numbers[0]}-${numbers.at(-1)}`;
}

/** A model that fails the requests of the ranges and answers the others. */
function failingOn(errorClass: ErrorClass, ...ranges: string[]) {
  return (rows: Rows) => (ranges.includes(rangeOf(rows)) ? failedAs(errorClass) : answerTo(rows));
}

describe('the job that translates a scene', () => {
  test('goes through 90 lines in three calls and writes each as the model of the job', async () => {
    const work = await sceneWork(database, newLines(90));
    expect(await work.pass()).toMatchObject({ kind: 'done', usage: usageOf(3) });
    expect(work.requests.map(({ rows }) => rows.length)).toEqual([40, 40, 10]);
    expect(await textsOf(work)).toEqual(textsFor(0, 90));
    // The line right before the second chunk, with the text the first call gave it.
    expect(work.requests[1]?.user).toContain('line 40\n  = T line 40');
    const versions = await database.db
      .select()
      .from(lineTranslationVersions)
      .where(inArray(lineTranslationVersions.lineId, work.lineIds))
      .orderBy(asc(lineTranslationVersions.lineId));
    expect(versions).toHaveLength(90);
    for (const version of versions) {
      expect(version).toMatchObject({ changedBy: 'model', modelId: MODEL_ID, jobId: work.jobId });
    }
    const progress = await work.progress();
    expect(progress).toEqual({ ...NO_PROGRESS, next: 120, written: 90 });
    const { projectId, sceneId, language } = work;
    const told = { channel: LINES_CHANNEL, payload: { projectId, sceneId, language } };
    expect(work.events).toEqual([told, told, told].map((event) => expect.objectContaining(event)));
    expect(work.faults).toEqual([]);
  });

  test('writes each line with the version of the facts its attempt began by', async () => {
    const work = await sceneWork(database, newLines(90));
    const setFactsVersion = async (factsVersion: number): Promise<void> => {
      const isTheProject = eq(projects.id, work.projectId);
      await database.db.update(projects).set({ factsVersion }).where(isTheProject);
    };
    await setFactsVersion(3);
    const first = await work.pass(async (rows, call) => {
      await setFactsVersion(4);
      return call < 3 ? answerTo(rows) : { kind: 'waits', reason: 'rate_limit' };
    });
    expect(first).toMatchObject({ kind: 'handBack' });
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    const versions = [...Array<number>(80).fill(3), ...Array<number>(10).fill(4)];
    expect(await factsVersionsOf(work)).toEqual([versions, versions]);
  });

  test("leaves a human's line and a closed line as they are and asks for neither", async () => {
    const work = await sceneWork(database, [
      { versions: [{ text: 'by a human', changedBy: 'human' }] },
      { versions: [{ text: 'on his word', changedBy: 'on_human_word' }] },
      { notTranslatedReason: 'a name of a file' },
      { versions: [{ text: 'by a model' }] },
      {},
    ]);
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(work.requests.map(({ rows }) => rows)).toEqual([
      [
        { n: 1, source: 'line 4' },
        { n: 2, source: 'line 5' },
      ],
    ]);
    const texts = ['by a human', 'on his word', null, ...textsFor(3, 5)];
    expect(await textsOf(work)).toEqual(texts);
    expect(await work.progress()).toMatchObject({ written: 2, kept: 2, missed: 0 });
  });

  test('makes no call for a chunk with nothing to ask for, and counts its lines', async () => {
    const human: TestLine = { versions: [{ text: 'by a human', changedBy: 'human' }] };
    const work = await sceneWork(database, newLines(CHUNK_LINES).fill(human));
    expect(await work.pass()).toMatchObject({ kind: 'done', usage: usageOf(0) });
    expect(await work.progress()).toMatchObject({ written: 0, kept: CHUNK_LINES, missed: 0 });
    expect(work.events).toEqual([]);
  });

  test('counts the lines a short answer leaves out, and goes on', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES + 2));
    const outcome = await work.pass((rows, call) =>
      answerTo(call === 1 ? rows.filter(({ n }) => n !== 3 && n !== 40) : rows.slice(1)),
    );
    expect(outcome).toMatchObject({ kind: 'done' });
    const texts: (string | null)[] = textsFor(0, 42);
    expect(await textsOf(work)).toEqual(texts.with(2, null).with(39, null).with(40, null));
    const progress = { written: 39, kept: 0, missed: 3, missedAt: [3, 40, 41] };
    expect(await work.progress()).toMatchObject(progress);
  });

  test('passes over a number nobody asked for, and writes no line from a repeated number on', async () => {
    const work = await sceneWork(database, newLines(4));
    const outcome = await work.pass(() =>
      answerWith([
        { n: 1, text: 'first' },
        { n: 2, text: 'second' },
        { n: 3, text: 'third' },
        { n: 3, text: 'fourth' },
        { n: 4, text: 'fifth' },
        { n: 9, text: 'of no line' },
      ]),
    );
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(await textsOf(work)).toEqual(['first', 'second', null, null]);
    expect(await work.progress()).toMatchObject({ written: 2, missed: 2, missedAt: [3, 4] });
  });

  test('hands itself back when its role waits, and goes on from the first line not gone through', async () => {
    const work = await sceneWork(database, newLines(90));
    const first = await work.pass((rows, call) =>
      call === 1 ? answerTo(rows) : { kind: 'waits', reason: 'rate_limit' },
    );
    expect(first).toEqual({ kind: 'handBack', usage: usageOf(2) });
    expect(await work.progress()).toMatchObject({ next: 40, written: 40 });
    expect(await work.pass()).toMatchObject({ kind: 'done', usage: usageOf(2) });
    expect(work.requests[2]?.rows[0]).toEqual({ n: 1, source: 'line 41' });
    expect(await textsOf(work)).toEqual(textsFor(0, 90));
    expect(await work.progress()).toMatchObject({ written: 90, kept: 0, missed: 0 });
  });

  test('stops between two chunks of a paused run and keeps what it wrote', async () => {
    const work = await sceneWork(database, newLines(50));
    let isPaused = false;
    const outcome = await work.pass(
      (rows) => {
        isPaused = true;
        return answerTo(rows);
      },
      { shouldHandBack: () => isPaused },
    );
    expect(outcome).toEqual({ kind: 'handBack', usage: usageOf(1) });
    expect(await textsOf(work)).toEqual([...textsFor(0, 40), ...newLines(10).map(() => null)]);
  });

  test('writes nothing of an answer that came with the stop of its run', async () => {
    const work = await sceneWork(database, newLines(2));
    const stop = new AbortController();
    const outcome = await work.pass(
      (rows) => {
        stop.abort();
        return answerTo(rows);
      },
      { signal: stop.signal },
    );
    expect(outcome).toEqual({ kind: 'handBack', usage: usageOf(1) });
    expect(await textsOf(work)).toEqual([null, null]);
    expect(await work.progress()).toBeNull();
  });

  test('ends with the class and the reason of a failure of the service, and misses no line', async () => {
    const work = await sceneWork(database, newLines(2));
    const reason = 'the words of the service';
    const outcome = await work.pass(() => ({ ...failedAs('transient'), reason }));
    expect(outcome).toEqual({ kind: 'failed', errorClass: 'transient', reason, usage: usageOf(1) });
    expect(await textsOf(work)).toEqual([null, null]);
    expect(await work.progress()).toBeNull();
  });

  test('ends with the reason of a call that threw, and tells it', async () => {
    const work = await sceneWork(database, newLines(2));
    const outcome = await work.pass(() => Promise.reject(new Error('the database is gone')));
    const reason = 'the database is gone';
    const usage = usageOf(1);
    expect(outcome).toEqual({ kind: 'failed', errorClass: 'internal', reason, usage });
    expect(work.faults).toEqual([expect.stringContaining(reason)]);
  });

  test('writes nothing and tells no page once the job was taken from it', async () => {
    const work = await sceneWork(database, newLines(2));
    const outcome = await work.pass(async (rows) => {
      await work.queue.cancel(work.jobId);
      return answerTo(rows);
    });
    expect(outcome).toMatchObject({ kind: 'handBack' });
    expect(await textsOf(work)).toEqual([null, null]);
    expect(work.events).toEqual([]);
  });

  test('keeps the text a human saved during the call, and counts it as kept', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES + 1));
    const outcome = await work.pass(async (rows, call) => {
      if (call === 1) {
        await work.saveAsHuman(1, 'by a human');
      }
      return answerTo(rows);
    });
    expect(outcome).toMatchObject({ kind: 'done' });
    const texts = textsFor(0, CHUNK_LINES + 1).with(1, 'by a human');
    expect(await textsOf(work)).toEqual(texts);
    const lines = await work.lines();
    expect(lines[1]?.translation).toMatchObject({ lastChangedBy: 'human', seq: 1 });
    const progress = { written: CHUNK_LINES, kept: 1, missed: 0, missedAt: [] };
    expect(await work.progress()).toMatchObject(progress);
  });

  test('leaves a line another model wrote during the call, and counts it as changed meanwhile', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES + 1));
    const outcome = await work.pass(async (rows, call) => {
      if (call === 1) {
        await work.saveAsModel(1, 'by another model');
      }
      return answerTo(rows);
    });
    expect(outcome).toMatchObject({ kind: 'done' });
    const texts = textsFor(0, CHUNK_LINES + 1).with(1, 'by another model');
    expect(await textsOf(work)).toEqual(texts);
    const lines = await work.lines();
    expect(lines[1]?.translation).toMatchObject({ lastChangedBy: 'model', seq: 1 });
    const counts = { written: CHUNK_LINES, missed: 1, outdated: 1, missedAt: [2] };
    expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: 2 * CHUNK_LINES, ...counts });
  });

  test.each([
    ['closed', { notTranslatedReason: 'a name of a file' }],
    ['given another original', { source: 'another original', sourceRevision: 2 }],
    ['removed from the files', { removedInVersionId: linesTable.appearedInVersionId }],
  ])('counts a line %s during the call as changed meanwhile', async (_, change) => {
    const work = await sceneWork(database, newLines(3));
    const [, lineId = ''] = work.lineIds;
    const outcome = await work.pass(async (rows) => {
      await database.db.update(linesTable).set(change).where(eq(linesTable.id, lineId));
      return answerTo(rows);
    });
    expect(outcome).toMatchObject({ kind: 'done' });
    // The second line has no translation and no version of one: the others have both.
    const written = [0, undefined, 0];
    expect(await factsVersionsOf(work)).toEqual([written, written]);
    const counts = { written: 2, missed: 1, outdated: 1, missedAt: [2] };
    expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: CHUNK_LINES, ...counts });
  });

  test('leaves the lines whose text the checks refuse, and counts each by what was found', async () => {
    const work = await sceneWork(database, [
      {},
      {},
      { versions: [{ text: 'by a model before' }] },
      {},
      {},
      { versions: [{ text: 'by a model before' }] },
    ]);
    const refusedTexts = ['집에 帰る', '[narration] 집', '[narration] 집に', '꽃の'];
    const [letter = '', mark = '', both = '', again = ''] = refusedTexts;
    const outcome = await work.pass((rows) => {
      const texts = [undefined, letter, mark, both, undefined, again];
      return answerWith(
        rows.map(({ n, source }, index) => ({ n, text: texts[index] ?? textOf(source) })),
      );
    });
    expect(outcome).toMatchObject({ kind: 'done' });
    const before = 'by a model before';
    const texts = [textOf('line 1'), null, before, null, textOf('line 5'), before];
    expect(await textsOf(work)).toEqual(texts);
    const counts = { written: 2, missed: 4, sourceLeft: 3, requestMark: 1 };
    const progress = { ...NO_PROGRESS, next: CHUNK_LINES, ...counts, missedAt: [2, 3, 4, 6] };
    expect(await work.progress()).toEqual(progress);
    // The model's refused texts are kept nowhere: no version holds one, and nothing tells of one.
    const versions = await database.db
      .select({ text: lineTranslationVersions.text })
      .from(lineTranslationVersions)
      .where(inArray(lineTranslationVersions.lineId, work.lineIds));
    expect(versions.map(({ text }) => text).sort()).toEqual(
      [textOf('line 1'), textOf('line 5'), before, before].sort(),
    );
    expect(work.faults).toEqual([]);
    const told = JSON.stringify([outcome, work.events]);
    expect(refusedTexts.filter((text) => told.includes(text))).toEqual([]);
  });

  test('ends as done when no page could be told, with the fault told once for each chunk', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES + 1));
    work.hub.subscribe(() => {
      throw new Error('the listener broke');
    });
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(await textsOf(work)).toEqual(textsFor(0, CHUNK_LINES + 1));
    const fault = expect.stringContaining('the listener broke');
    expect(work.faults).toEqual([fault, fault]);
  });

  test('gives the model the languages and the names of a project with no facts', async () => {
    const work = await sceneWork(database, [{ source: 'Hello, Gate', speaker: 'npc_1' }]);
    const { projectId, language } = work;
    const { workspaceId } = database;
    const noNotes = { note: null, mentionNote: null, aliases: [] };
    await replacePromptNames(database.db, { workspaceId, projectId, language }, [
      { kind: 'character', source: 'npc_1', target: 'The Guard', ...noNotes },
      { kind: 'term', source: 'Gate', target: 'The Portal', ...noNotes },
    ]);
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    const [request] = work.requests;
    expect(request?.system).toContain('from Japanese into Korean');
    expect(request?.user).toContain('1. [dialogue] (speaker: The Guard) Hello, Gate');
    expect(request?.user).toContain('- Gate → The Portal');
    expect(await factsVersionsOf(work)).toEqual([[0], [0]]);
  });

  test('gives the model the facts of a project that has them, and none of its names', async () => {
    const work = await sceneWork(database, [
      { source: 'Hello, Gate', speaker: 'Guard' },
      { source: 'Oren waves.' },
    ]);
    const { projectId, language } = work;
    const { db, workspaceId } = database;
    const named = { source: 'Gate', target: 'The Portal', aliases: [], note: null };
    const names = [{ kind: 'term', ...named, mentionNote: null }];
    await replacePromptNames(db, { workspaceId, projectId, language }, names);
    const card = { id: randomUUIDv7(), aliases: [], description: null, humanFields: [] };
    const guard = { ...card, sourceName: 'Guard', gender: 'female', name: 'The Guard' } as const;
    const oren = { ...card, id: randomUUIDv7(), sourceName: 'Oren', gender: 'male' } as const;
    const gate = {
      id: randomUUIDv7(),
      source: 'Gate',
      termKind: 'place',
      target: 'The Arch',
    } as const;
    const form = { quote: null, humanFields: [] };
    const facts = {
      projectId,
      language,
      characters: [
        { ...guard, manner: 'short sentences', note: 'never laughs' },
        { ...oren, name: null, manner: 'slow', note: null },
      ],
      terms: [{ ...gate, forbidden: [], note: null, humanFields: [] }],
      addresses: [
        { ...form, id: randomUUIDv7(), voice: { speakerId: guard.id }, form: 'du' },
        { ...form, id: randomUUIDv7(), voice: { lineKind: 'narration' as const }, form: 'Sie' },
      ],
    };
    const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
    expect(made).toEqual({ kind: 'created', version: 1 });
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(work.requests.map(({ user }) => user)).toEqual([
      `# Characters
- Guard → The Guard: female; short sentences; never laughs; says «du» to one person they speak to
- Oren: male
- [narration] lines: say «Sie» to the reader

# Glossary
- Gate → The Arch

# Chunk to translate
1. [dialogue] (speaker: The Guard) Hello, Gate
2. [narration] Oren waves.`,
    ]);
    expect(await factsVersionsOf(work)).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});

describe('a fact changed while the model answers', () => {
  test('leaves the lines with the version their request told, and is in the next one', async () => {
    const work = await sceneWork(database, [{ source: 'Hello, Gate' }, {}]);
    const { projectId, language } = work;
    const { db, userId } = database;
    const id = randomUUIDv7();
    const gate = { id, source: 'Gate', termKind: null, target: 'The Arch' };
    const terms = [{ ...gate, forbidden: [], note: null, humanFields: [] }];
    const facts = { projectId, language, characters: [], terms, addresses: [] };
    await db.transaction((transaction) => createFactsIn(transaction, facts));
    const correction = {
      projectId,
      language,
      reason: 'edit',
      source: { changedBy: 'human', authorId: userId },
      write: { fact: 'term', id, set: { target: 'The Portal' } },
    } as const;
    let changed: Awaited<ReturnType<typeof changeFact>> | undefined;
    const outcome = await work.pass(async (rows) => {
      changed = await changeFact(db, correction);
      return answerTo(rows);
    });
    expect(changed).toMatchObject({ kind: 'changed', version: 2 });
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(await factsVersionsOf(work)).toEqual([
      [1, 1],
      [1, 1],
    ]);
    await work.askAgain();
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(await factsVersionsOf(work)).toEqual([
      [2, 2],
      [2, 2],
    ]);
    const told = work.requests.map(({ user }) => /^- Gate → .*$/m.exec(user)?.[0]);
    expect(told).toEqual(['- Gate → The Arch', '- Gate → The Portal']);
  });
});

describe('a request the model fails to answer', () => {
  test('is asked again in parts, and only the part that fails too is missed', async () => {
    const work = await sceneWork(database, newLines(200));
    const outcome = await work.pass(failingOn('refusal', '81-120', '101-110'));
    expect(outcome).toMatchObject({ kind: 'done', usage: usageOf(9) });
    const parts = ['81-90', '91-100', '101-110', '111-120'];
    const spans = ['1-40', '41-80', '81-120', ...parts, '121-160', '161-200'];
    expect(work.requests.map(({ rows }) => rangeOf(rows))).toEqual(spans);
    const texts = [...textsFor(0, 100), ...newLines(10).map(() => null), ...textsFor(110, 200)];
    expect(await textsOf(work)).toEqual(texts);
    const missed = { missed: 10, refused: 10, missedAt: numbersFrom(101, 10) };
    expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: 200, written: 190, ...missed });
  });

  test.each([
    ['a chunk whose answer was cut off', 'truncated', 120, ['81-120']],
    ['chunks far from each other', 'invalid_json', 400, ['41-80', '161-200', '281-320']],
  ] as const)(
    'leaves nothing missed when every part is answered: %s',
    async (_, errorClass, lines, failing) => {
      const work = await sceneWork(database, newLines(lines));
      expect(await work.pass(failingOn(errorClass, ...failing))).toMatchObject({ kind: 'done' });
      expect(work.requests).toHaveLength(lines / CHUNK_LINES + 4 * failing.length);
      expect(await textsOf(work)).toEqual(textsFor(0, lines));
      expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: lines, written: lines });
    },
  );

  test.each([
    ['truncated', 'cutOff'],
    ['invalid_json', 'unreadable'],
    ['schema_violation', 'unreadable'],
    ['validation', 'unreadable'],
  ] as const)('counts the lines of a part that ended as %s as %s', async (errorClass, reason) => {
    const work = await sceneWork(database, newLines(CHUNK_LINES));
    const outcome = await work.pass(failingOn(errorClass, '1-40', '11-20'));
    expect(outcome).toMatchObject({ kind: 'done' });
    const missed = { missed: 10, [reason]: 10, missedAt: numbersFrom(11, 10) };
    const progress = { ...NO_PROGRESS, next: CHUNK_LINES, written: 30, ...missed };
    expect(await work.progress()).toEqual(progress);
  });

  test('is asked in parts no more after five failures in a row: a scene refused whole costs little', async () => {
    const work = await sceneWork(database, newLines(480));
    const outcome = await work.pass(() => failedAs('refusal'));
    expect(outcome).toMatchObject({ kind: 'done', usage: usageOf(16) });
    const missed = { missed: 480, refused: 480, missedAt: numbersFrom(1, MISSED_AT_LIMIT) };
    expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: 480, ...missed });
  });

  test('is asked in parts again once the model has answered one', async () => {
    const work = await sceneWork(database, newLines(120));
    const first = ['1-40', '1-10', '11-20', '21-30', '31-40'];
    const outcome = await work.pass(failingOn('refusal', ...first, '81-120'));
    expect(outcome).toMatchObject({ kind: 'done' });
    const last = ['81-120', '81-90', '91-100', '101-110', '111-120'];
    const spans = work.requests.map(({ rows }) => rangeOf(rows));
    expect(spans).toEqual([...first, '41-80', ...last]);
    expect(await work.progress()).toMatchObject({ written: 80, missed: 40, refused: 40 });
  });

  test('is missed after one call when it asks for no more lines than a part', async () => {
    const human: TestLine = { versions: [{ text: 'by a human', changedBy: 'human' }] };
    const work = await sceneWork(database, [...newLines(8), ...newLines(32).fill(human)]);
    const outcome = await work.pass(() => failedAs('refusal'));
    expect(outcome).toMatchObject({ kind: 'done', usage: usageOf(1) });
    const missed = { missed: 8, refused: 8, missedAt: numbersFrom(1, 8) };
    expect(await work.progress()).toEqual({ ...NO_PROGRESS, next: 40, kept: 32, ...missed });
  });

  test('keeps the parts gone through when its role waits: the next pass begins after them', async () => {
    const work = await sceneWork(database, newLines(60));
    const failing = failingOn('refusal', '1-40', '1-10');
    const first = await work.pass((rows) =>
      rangeOf(rows) === '21-30' ? { kind: 'waits', reason: 'rate_limit' } : failing(rows),
    );
    expect(first).toEqual({ kind: 'handBack', usage: usageOf(4) });
    const missed = { missed: 10, refused: 10, missedAt: numbersFrom(1, 10) };
    const progress = { ...NO_PROGRESS, next: 20, written: 10, ...missed };
    expect(await work.progress()).toEqual(progress);
    expect(await work.pass()).toMatchObject({ kind: 'done', usage: usageOf(1) });
    expect(work.requests.slice(4).map(({ rows }) => rangeOf(rows))).toEqual(['21-60']);
    expect(await work.progress()).toMatchObject({ next: 60, written: 50, missed: 10 });
  });

  test('ends the attempt when the job was taken from it before a missed part was counted', async () => {
    const work = await sceneWork(database, newLines(CHUNK_LINES));
    const outcome = await work.pass(async (_, call) => {
      if (call === 2) {
        await work.queue.cancel(work.jobId);
      }
      return failedAs('refusal');
    });
    expect(outcome).toEqual({ kind: 'handBack', usage: usageOf(2) });
    expect(await work.progress()).toBeNull();
  });

  test('misses no line when the stop of the run came with it', async () => {
    const work = await sceneWork(database, newLines(2));
    const stop = new AbortController();
    const model = () => {
      stop.abort();
      return failedAs('refusal');
    };
    const outcome = await work.pass(model, { signal: stop.signal });
    expect(outcome).toEqual({ kind: 'handBack', usage: usageOf(1) });
    expect(await work.progress()).toBeNull();
  });
});
