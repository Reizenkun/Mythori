import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { lines as linesTable, lineTranslationVersions } from '../../../database/index.ts';
import { replacePromptNames } from '../../../prompt-names/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import type { TestLine } from '../../../test-project/index.ts';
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

/** The texts the stand-in gives the lines at the positions from `from` up to `to`. */
function textsFor(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => textOf(`line ${from + index + 1}`));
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
    expect(progress).toEqual({ next: 120, written: 90, kept: 0, missed: 0, missedAt: [] });
    const { projectId, sceneId, language } = work;
    const told = { channel: LINES_CHANNEL, payload: { projectId, sceneId, language } };
    expect(work.events).toEqual([told, told, told].map((event) => expect.objectContaining(event)));
    expect(work.faults).toEqual([]);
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

  test.each(['truncated', 'refusal'] as const)(
    'ends with the class of a failed call: %s',
    async (errorClass) => {
      const work = await sceneWork(database, newLines(2));
      const outcome = await work.pass(() => ({
        kind: 'failed',
        classified: { errorClass, detail: 'a detail' },
        reason: 'the words of the service',
      }));
      const reason = 'the words of the service';
      expect(outcome).toEqual({ kind: 'failed', errorClass, reason, usage: usageOf(1) });
      expect(await textsOf(work)).toEqual([null, null]);
    },
  );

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

  test('counts a line closed during the call as missed', async () => {
    const work = await sceneWork(database, newLines(3));
    const [, lineId = ''] = work.lineIds;
    const outcome = await work.pass(async (rows) => {
      const closed = { notTranslatedReason: 'a name of a file' };
      await database.db.update(linesTable).set(closed).where(eq(linesTable.id, lineId));
      return answerTo(rows);
    });
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(await textsOf(work)).toEqual([textOf('line 1'), null, textOf('line 3')]);
    expect(await work.progress()).toMatchObject({ written: 2, kept: 0, missed: 1, missedAt: [2] });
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

  test('gives the model the languages and the names of the project', async () => {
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
  });
});
