import type { LocalDatabase, LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import { EventHub } from '@mythori/data/events/index.ts';
import type { Fault, JobKind, Loop, LoopSetup } from '@mythori/data/queue/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { dataOpener, LOOP_STOP_LIMIT_MS } from '../../../src/tools/open-data/open-data.ts';
import type { OpenDataParts } from '../../../src/types/open-data.ts';

const SETUP: LocalDatabaseSetup = { dataFolder: 'data', onLog: () => undefined };
const START_MS = Date.UTC(2026, 11, 22, 10, 0, 0);
const START = '2026-12-22T10:00:00.000Z';

// What a bench notes of its stand-ins, beside the journal's lines.
const LOOP_ASKED = 'the loop is asked to stop';
const DATABASE_CLOSES = 'the database closes';

const LATE = "the queue's loop had not stopped 20000 ms after it was asked";
const LATE_LINE = `backend: ${LATE}; the database is closed without it\n`;
const LATE_WITH_JOBS = `${LATE}, with 2 jobs still in hand: 7, 9`;
const LATE_WITH_JOBS_LINE = `backend: ${LATE_WITH_JOBS}; the database is closed without it\n`;
const ENDED_WITH_JOB = "the queue's loop stopped with 1 jobs still in hand: 7";
const ENDED_WITH_JOB_LINE = `backend: ${ENDED_WITH_JOB}; the database is closed under them\n`;
const LEAD_LOST: Fault = { where: 'lead', message: 'the lead of the queue was lost: gone' };
const LEAD_LOST_LINE = `backend: the queue's loop at ${START}, lead: ${LEAD_LOST.message}\n`;
const LEAD_LOST_COUNT = `backend: the queue's loop, lead, 1 more of the same since ${START}: ${LEAD_LOST.message}\n`;

function kindNamed(name: string): JobKind {
  return { name, work: async () => ({ kind: 'handBack' }) };
}

function notStarted(): never {
  throw new Error('the loop has no timing');
}

/**
 * An opener over stand-ins for the database, the loop and the journal. `happened` holds the
 * journal's lines, each ask of the loop's stop and each close of the database, in their order.
 */
function benchOf(given: Partial<OpenDataParts> = {}) {
  const happened: string[] = [];
  let isJournalBroken = false;
  const journal: JournalWrite = (text) => {
    if (isJournalBroken) {
      throw new Error('the journal is full');
    }
    happened.push(text);
  };
  const close = vi.fn<LocalDatabase['close']>(async () => {
    happened.push(DATABASE_CLOSES);
  });
  const database: LocalDatabase = {
    db: {} as LocalDatabase['db'],
    account: { userId: 'user', workspaceId: 'workspace' },
    close,
  };
  const stopped = Promise.withResolvers<void>();
  const stop = vi.fn<Loop['stop']>(() => {
    happened.push(LOOP_ASKED);
    return stopped.promise;
  });
  let inHand: readonly number[] = [];
  const open = vi.fn<OpenDataParts['open']>(async () => database);
  const removeOldEvents = vi.fn<OpenDataParts['removeOldEvents']>(async () => undefined);
  const startLoop = vi.fn<OpenDataParts['startLoop']>(() => ({
    isLeading: () => true,
    nudge: () => undefined,
    stop,
    inHand: () => [...inHand],
  }));
  const parts: OpenDataParts = {
    open,
    removeOldEvents,
    startLoop,
    kinds: () => [],
    limits: async () => ({}),
    journal,
    ...given,
  };
  return {
    parts,
    happened,
    database,
    close,
    stop,
    open,
    removeOldEvents,
    startLoop,
    /** Ends the loop's stop, asked already or not. */
    endLoop: stopped.resolve,
    /** Sets the jobs the loop has in hand: none until it is called. */
    holdJobs: (...ids: number[]): void => {
      inHand = ids;
    },
    breakJournal: (isNowBroken: boolean): void => {
      isJournalBroken = isNowBroken;
    },
    /** The setup of the loop of the given open, the first by default. */
    loopSetup: (index = 0): LoopSetup => {
      const call = startLoop.mock.calls[index];
      if (call === undefined) {
        throw new Error(`no loop was started for open ${index}`);
      }
      return call[0];
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: START_MS });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the opener', () => {
  test('gives the opened database with a hub of events, and its close closes the database', async () => {
    const bench = benchOf();
    bench.endLoop();
    const data = await dataOpener(bench.parts)(SETUP);
    expect(bench.open.mock.calls).toEqual([[SETUP]]);
    expect(data.db).toBe(bench.database.db);
    expect(data.account).toBe(bench.database.account);
    expect(data.hub).toBeInstanceOf(EventHub);
    expect(bench.close).not.toHaveBeenCalled();
    await data.close();
    expect(bench.close).toHaveBeenCalledTimes(1);
  });

  test('gives the error of a database that does not open, and starts no loop', async () => {
    const error = new Error('initdb ended with code 1');
    const bench = benchOf({ open: () => Promise.reject(error) });
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toBe(error);
    expect(bench.startLoop).not.toHaveBeenCalled();
  });

  test.each([
    { what: 'two kinds of one name', kinds: [kindNamed('check'), kindNamed('check')] },
    { what: 'a kind with a blank name', kinds: [kindNamed(' ')] },
  ])('refuses $what: the database is closed, and no loop starts', async ({ kinds }) => {
    const bench = benchOf({ kinds: () => kinds });
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toThrow(TypeError);
    expect(bench.happened).toEqual([DATABASE_CLOSES]);
    expect(bench.startLoop).not.toHaveBeenCalled();
  });

  test('starts the loop on the queue, the kinds, the limits and the waiting roles, with the hub and the control it gives', async () => {
    const kinds = [kindNamed('check'), kindNamed('scene')];
    const bench = benchOf({ kinds: () => kinds });
    const { limits } = bench.parts;
    const data = await dataOpener(bench.parts)(SETUP);
    expect(bench.startLoop).toHaveBeenCalledTimes(1);
    const setup = bench.loopSetup();
    expect(setup.queue).toMatchObject({
      claim: expect.any(Function),
      takeLead: expect.any(Function),
    });
    expect(setup.registry.names()).toEqual(['check', 'scene']);
    expect(setup.registry.kind('scene')).toBe(kinds[1]);
    expect(setup.limits).toBe(limits);
    expect(setup.waiting).toEqual(expect.any(Function));
    expect(setup.hub).toBe(data.hub);
    expect(setup.control).toBe(data.control);
  });

  test('makes the kinds in each open, with the database and the hub that open gives', async () => {
    const kinds = vi.fn<OpenDataParts['kinds']>(() => [kindNamed('check')]);
    const bench = benchOf({ kinds });
    bench.open.mockResolvedValueOnce(benchOf().database).mockResolvedValueOnce(benchOf().database);
    const opener = dataOpener(bench.parts);
    expect(kinds).not.toHaveBeenCalled();
    for (const index of [0, 1]) {
      const { db, hub } = await opener(SETUP);
      expect(kinds).toHaveBeenCalledTimes(index + 1);
      // By identity: two stand-ins of a database are equal.
      expect(kinds.mock.calls[index]?.[0].db).toBe(db);
      expect(kinds.mock.calls[index]?.[0].hub).toBe(hub);
      const made = kinds.mock.results[index]?.value[0];
      expect(bench.loopSetup(index).registry.kind('check')).toBe(made);
    }
  });

  test('gives the loop no timing: the loop waits for its jobs by its own', async () => {
    const bench = benchOf();
    await dataOpener(bench.parts)(SETUP);
    expect(bench.loopSetup().timing).toBeUndefined();
  });

  test('reads its parts once: what changes in them while the database opens reaches no loop', async () => {
    const opened = Promise.withResolvers<LocalDatabase>();
    const kinds = () => [kindNamed('check')];
    const bench = benchOf({ kinds, open: () => opened.promise });
    const { limits } = bench.parts;
    const opening = dataOpener(bench.parts)(SETUP);
    const other = benchOf({ kinds: () => [kindNamed('scene')] });
    Object.assign(bench.parts, other.parts);
    opened.resolve(bench.database);
    await opening;

    expect(other.removeOldEvents).not.toHaveBeenCalled();
    expect(bench.removeOldEvents).toHaveBeenCalledTimes(1);
    expect(other.startLoop).not.toHaveBeenCalled();
    const setup = bench.loopSetup();
    expect(setup.registry.names()).toEqual(['check']);
    expect(setup.limits).toBe(limits);
    setup.onFault(LEAD_LOST);
    expect(other.happened).toEqual([]);
    expect(bench.happened).toEqual([LEAD_LOST_LINE]);
  });

  test('names the worker once for all its opens, and another opener names another', async () => {
    const bench = benchOf();
    const opener = dataOpener(bench.parts);
    await opener(SETUP);
    await opener(SETUP);
    await dataOpener(bench.parts)(SETUP);
    const [first, second, other] = [0, 1, 2].map((index) => bench.loopSetup(index).worker);
    expect(first).toMatch(/^backend-[0-9a-f-]{36}$/);
    expect(second).toBe(first);
    expect(other).toMatch(/^backend-[0-9a-f-]{36}$/);
    expect(other).not.toBe(first);
  });
});

describe('the old events', () => {
  test('are removed once from the opened database before the loop starts, and nothing is told of it', async () => {
    const bench = benchOf();
    await dataOpener(bench.parts)(SETUP);
    expect(bench.removeOldEvents).toHaveBeenCalledTimes(1);
    expect(bench.removeOldEvents.mock.calls[0]?.[0]).toBe(bench.database.db);
    expect(bench.removeOldEvents).toHaveBeenCalledBefore(bench.startLoop);
    expect(bench.happened).toEqual([]);
  });

  test('are waited for: until their removal ends the database is not open and no loop starts', async () => {
    const called = Promise.withResolvers<void>();
    const removed = Promise.withResolvers<void>();
    const removeOldEvents = (): Promise<void> => {
      called.resolve();
      return removed.promise;
    };
    const bench = benchOf({ removeOldEvents });
    let isOpen = false;
    const opening = dataOpener(bench.parts)(SETUP).then(() => {
      isOpen = true;
    });
    await called.promise;
    await vi.advanceTimersByTimeAsync(0);
    expect(isOpen).toBe(false);
    expect(bench.startLoop).not.toHaveBeenCalled();
    removed.resolve();
    await opening;
    expect(bench.startLoop).toHaveBeenCalledTimes(1);
  });

  test.each<{ how: string; removeOldEvents: OpenDataParts['removeOldEvents']; told: string }>([
    {
      how: 'rejects',
      removeOldEvents: () => Promise.reject(new Error('Query read timeout')),
      told: 'Query read timeout',
    },
    {
      how: 'throws a text at the call',
      removeOldEvents: () => {
        throw 'no pool';
      },
      told: 'no pool',
    },
    {
      how: 'rejects with a reason of two lines',
      removeOldEvents: () => Promise.reject(new Error('the connection\nis broken')),
      told: 'the connection\n  is broken',
    },
  ])(
    'whose removal $how keep nothing from opening: the journal has one record of it, and the loop starts',
    async ({ removeOldEvents, told }) => {
      const bench = benchOf({ removeOldEvents });
      const data = await dataOpener(bench.parts)(SETUP);
      expect(data.db).toBe(bench.database.db);
      expect(bench.startLoop).toHaveBeenCalledTimes(1);
      expect(bench.happened).toEqual([`backend: the removal of old events failed: ${told}\n`]);
    },
  );

  test('whose removal fails keep nothing from opening when the journal takes no line either', async () => {
    const bench = benchOf();
    bench.removeOldEvents.mockRejectedValue(new Error('Query read timeout'));
    bench.breakJournal(true);
    await dataOpener(bench.parts)(SETUP);
    expect(bench.startLoop).toHaveBeenCalledTimes(1);
    expect(bench.close).not.toHaveBeenCalled();
  });

  test('are removed again at the next open, from the database it opened', async () => {
    const [first, second] = [benchOf().database, benchOf().database];
    const bench = benchOf();
    bench.open.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const opener = dataOpener(bench.parts);
    await opener(SETUP);
    await opener(SETUP);
    const cleared = bench.removeOldEvents.mock.calls.map(([db]) => db);
    expect(cleared).toHaveLength(2);
    // By identity: two stand-ins of a database are equal.
    expect(cleared[0]).toBe(first.db);
    expect(cleared[1]).toBe(second.db);
  });

  test('of a database that does not open are left alone', async () => {
    const bench = benchOf();
    const error = new Error('initdb ended with code 1');
    bench.open.mockRejectedValue(error);
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toBe(error);
    expect(bench.removeOldEvents).not.toHaveBeenCalled();
  });
});

describe('a fault of the loop', () => {
  test('is a line of the journal, written when it comes again if the journal did not take it', async () => {
    const bench = benchOf();
    await dataOpener(bench.parts)(SETUP);
    const { onFault } = bench.loopSetup();
    bench.breakJournal(true);
    expect(() => onFault(LEAD_LOST)).not.toThrow();
    bench.breakJournal(false);
    onFault(LEAD_LOST);
    onFault(LEAD_LOST);
    expect(bench.happened).toEqual([LEAD_LOST_LINE]);
  });

  test('counted in one open is written at once in the next', async () => {
    const bench = benchOf();
    const opener = dataOpener(bench.parts);
    await opener(SETUP);
    await opener(SETUP);
    bench.loopSetup(0).onFault(LEAD_LOST);
    bench.loopSetup(0).onFault(LEAD_LOST);
    bench.loopSetup(1).onFault(LEAD_LOST);
    expect(bench.happened).toEqual([LEAD_LOST_LINE, LEAD_LOST_LINE]);
  });

  test('that is still counted at the close is told before the database closes, and is written if it comes after', async () => {
    const bench = benchOf();
    bench.endLoop();
    const data = await dataOpener(bench.parts)(SETUP);
    const { onFault } = bench.loopSetup();
    onFault(LEAD_LOST);
    onFault(LEAD_LOST);
    await data.close();
    onFault(LEAD_LOST);
    expect(bench.happened).toEqual([
      LEAD_LOST_LINE,
      LOOP_ASKED,
      LEAD_LOST_COUNT,
      DATABASE_CLOSES,
      LEAD_LOST_LINE,
    ]);
  });
});

describe('a loop that does not start', () => {
  test('closes the database, and its error is the one that leaves', async () => {
    const bench = benchOf({ startLoop: notStarted });
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toThrow('the loop has no timing');
    expect(bench.happened).toEqual([DATABASE_CLOSES]);
  });

  test('is still the error that leaves when the database cannot be closed, which is a line of the journal', async () => {
    const bench = benchOf({ startLoop: notStarted });
    bench.close.mockRejectedValue(new Error('2 connections\nare still taken'));
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toThrow('the loop has no timing');
    expect(bench.happened).toEqual([
      "backend: the database could not be closed after the queue's loop did not start: " +
        '2 connections\n  are still taken\n',
    ]);
  });

  test('is still the error that leaves when the journal takes no line either', async () => {
    const bench = benchOf({ startLoop: notStarted });
    bench.close.mockRejectedValue(new Error('2 connections are still taken'));
    bench.breakJournal(true);
    await expect(dataOpener(bench.parts)(SETUP)).rejects.toThrow('the loop has no timing');
    expect(bench.close).toHaveBeenCalledTimes(1);
  });
});

describe("the stop of the queue's loop", () => {
  test('asks the loop once, gives every call the same promise, and leaves the database open', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    let hasEnded = false;
    const first = data.stopLoop();
    void first.then(() => {
      hasEnded = true;
    });
    expect(data.stopLoop()).toBe(first);
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS);
    expect(hasEnded).toBe(false);
    bench.endLoop();
    await first;
    expect(data.stopLoop()).toBe(first);
    expect(bench.happened).toEqual([LOOP_ASKED]);
  });

  test.each([
    { how: 'rejects', stop: () => Promise.reject(new Error('the loop\nis broken')) },
    {
      how: 'throws',
      stop: (): never => {
        throw new Error('the loop\nis broken');
      },
    },
  ])('resolves when the loop $how, with the reason in the journal', async ({ stop }) => {
    const bench = benchOf();
    bench.stop.mockImplementation(stop);
    const data = await dataOpener(bench.parts)(SETUP);
    await expect(data.stopLoop()).resolves.toBeUndefined();
    await data.close();
    expect(bench.happened).toEqual([
      "backend: the queue's loop failed to stop: the loop\n  is broken\n",
      DATABASE_CLOSES,
    ]);
  });

  test('rejects with the jobs still in hand when the loop ends with any, the same promise for every call, and the close after it names them and resolves', async () => {
    const bench = benchOf();
    bench.holdJobs(7, 9);
    const data = await dataOpener(bench.parts)(SETUP);
    const stopped = data.stopLoop();
    bench.endLoop();
    await expect(stopped).rejects.toThrow(/^it stopped with 2 jobs still in hand: 7, 9$/);
    expect(data.stopLoop()).toBe(stopped);
    await data.close();
    expect(bench.happened).toEqual([
      LOOP_ASKED,
      "backend: the queue's loop stopped with 2 jobs still in hand: 7, 9; the database is closed under them\n",
      DATABASE_CLOSES,
    ]);
  });

  test('rejects with a job that then leaves hand, and the close after it names no job', async () => {
    const bench = benchOf();
    bench.holdJobs(7);
    bench.endLoop();
    const data = await dataOpener(bench.parts)(SETUP);
    await expect(data.stopLoop()).rejects.toThrow(/^it stopped with 1 jobs still in hand: 7$/);
    bench.holdJobs();
    await data.close();
    expect(bench.happened).toEqual([LOOP_ASKED, DATABASE_CLOSES]);
  });

  test('rejects with a job that came to hand after the loop was asked', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    const stopped = data.stopLoop();
    bench.holdJobs(7);
    bench.endLoop();
    await expect(stopped).rejects.toThrow(/^it stopped with 1 jobs still in hand: 7$/);
  });
});

describe('the close', () => {
  test('of a loop nobody asked to stop asks it, and closes the database once it has', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    const closed = data.close();
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS - 1);
    expect(bench.happened).toEqual([LOOP_ASKED]);
    bench.endLoop();
    await closed;
    expect(bench.happened).toEqual([LOOP_ASKED, DATABASE_CLOSES]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('long after a loop that has stopped waits for nothing', async () => {
    const bench = benchOf();
    bench.endLoop();
    const data = await dataOpener(bench.parts)(SETUP);
    await data.stopLoop();
    await vi.advanceTimersByTimeAsync(30_000);
    await data.close();
    expect(bench.happened).toEqual([LOOP_ASKED, DATABASE_CLOSES]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('waits for a loop that does not stop only what is left of its limit since it was asked', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    void data.stopLoop();
    await vi.advanceTimersByTimeAsync(8_000);
    const closed = data.close();
    await vi.advanceTimersByTimeAsync(11_999);
    expect(bench.happened).toEqual([LOOP_ASKED]);
    await vi.advanceTimersByTimeAsync(1);
    await closed;
    expect(bench.happened).toEqual([LOOP_ASKED, LATE_LINE, DATABASE_CLOSES]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('passes a loop by at once when its limit has run out already', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    void data.stopLoop();
    await vi.advanceTimersByTimeAsync(25_000);
    // No timer moves from here: a close that waited for one would not end.
    await data.close();
    expect(bench.happened).toEqual([LOOP_ASKED, LATE_LINE, DATABASE_CLOSES]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('goes on as soon as the loop stops within the wait, and says nothing of it later', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    const closed = data.close();
    await vi.advanceTimersByTimeAsync(5_000);
    bench.endLoop();
    await closed;
    expect(bench.happened).toEqual([LOOP_ASKED, DATABASE_CLOSES]);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS);
    expect(bench.happened).toEqual([LOOP_ASKED, DATABASE_CLOSES]);
  });

  test('closes the database also when the journal takes none of its lines', async () => {
    const bench = benchOf();
    const data = await dataOpener(bench.parts)(SETUP);
    const { onFault } = bench.loopSetup();
    onFault(LEAD_LOST);
    onFault(LEAD_LOST);
    bench.breakJournal(true);
    const refused = expect(data.close()).rejects.toThrow(new Error(LATE));
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS);
    await refused;
    expect(bench.happened).toEqual([LEAD_LOST_LINE, LOOP_ASKED, DATABASE_CLOSES]);
  });

  test('of a loop that ends with a job in hand names it first, and rejects once the database is closed when no stop came before', async () => {
    const bench = benchOf();
    bench.holdJobs(7);
    bench.endLoop();
    const data = await dataOpener(bench.parts)(SETUP);
    await expect(data.close()).rejects.toThrow(new Error(ENDED_WITH_JOB));
    expect(bench.happened).toEqual([LOOP_ASKED, ENDED_WITH_JOB_LINE, DATABASE_CLOSES]);
  });

  test('of a loop that does not stop names the jobs in hand at the limit, and rejects once the database is closed when no stop came before', async () => {
    const bench = benchOf();
    bench.holdJobs(7, 9, 11);
    const data = await dataOpener(bench.parts)(SETUP);
    const refused = expect(data.close()).rejects.toThrow(new Error(LATE_WITH_JOBS));
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS - 1);
    expect(bench.happened).toEqual([LOOP_ASKED]);
    bench.holdJobs(7, 9);
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    expect(bench.happened).toEqual([LOOP_ASKED, LATE_WITH_JOBS_LINE, DATABASE_CLOSES]);
  });

  test('of a loop that does not stop names the jobs, and resolves when a stop came before', async () => {
    const bench = benchOf();
    bench.holdJobs(7, 9);
    const data = await dataOpener(bench.parts)(SETUP);
    void data.stopLoop();
    const closed = expect(data.close()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(LOOP_STOP_LIMIT_MS);
    await closed;
    expect(bench.happened).toEqual([LOOP_ASKED, LATE_WITH_JOBS_LINE, DATABASE_CLOSES]);
  });

  test("of a loop that ends with a job in hand rejects with the database's own error when that does not close", async () => {
    const bench = benchOf();
    bench.holdJobs(7);
    bench.endLoop();
    const error = new Error('2 connections are still taken');
    bench.close.mockRejectedValue(error);
    const data = await dataOpener(bench.parts)(SETUP);
    await expect(data.close()).rejects.toBe(error);
    expect(bench.happened).toEqual([LOOP_ASKED, ENDED_WITH_JOB_LINE]);
  });

  test("twice is one stop, one close of the database and one promise, which rejects with the database's error", async () => {
    const bench = benchOf();
    bench.endLoop();
    const error = new Error('2 connections are still taken');
    bench.close.mockRejectedValue(error);
    const data = await dataOpener(bench.parts)(SETUP);
    const closed = data.close();
    expect(data.close()).toBe(closed);
    await expect(closed).rejects.toBe(error);
    expect(data.close()).toBe(closed);
    expect(bench.stop).toHaveBeenCalledTimes(1);
    expect(bench.close).toHaveBeenCalledTimes(1);
  });
});
