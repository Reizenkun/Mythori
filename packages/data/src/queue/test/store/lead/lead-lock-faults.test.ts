import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { PoolClient, QueryConfig } from 'pg';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LEAD_QUERY_LIMIT_MS, leadOn, RETURN_LIMIT_MS } from '../../../store/lead/lead-lock.ts';
import type { LeadLock } from '../../../types/lead.ts';
import { unhandledDuring } from '../../tools/dispatcher/work-bench.ts';

/** What a query of the stand-in connection gets back: an answer, a failure, or a wait. */
type Answer = () => Promise<unknown>;

/** A query as the lead sends it, with the time its answer may take. */
type SentQuery = QueryConfig & { query_timeout?: number };

/** The return of the jobs left running the lead is given. */
type Returning = Parameters<typeof leadOn>[2];

/** What a call of a held return got: the connection, and the ids left out. */
interface ReturnCall {
  client: PoolClient;
  exceptIds: readonly number[];
}

const GIVEN_UP = 'the lead was given up before the jobs left running were returned';
const PAST_LIMIT = `the jobs left running were not returned within ${RETURN_LIMIT_MS} ms`;
const SESSION_ENDED = "the lead's session ended before the jobs left running were returned";

const lockGiven: Answer = async () => ({ rows: [{ held: true }] });
const lockNotGiven: Answer = async () => ({ rows: [{ held: false }] });
const unlocked: Answer = async () => ({ rows: [{ unlocked: true }] });

function failed(error: Error): Answer {
  return async () => {
    throw error;
  };
}

/** The answer to a query, held until the test opens the gate. */
function heldAnswer(): { answer: Answer; open: () => void; fail: (error: Error) => void } {
  const gate = Promise.withResolvers<unknown>();
  return {
    answer: () => gate.promise,
    open: () => gate.resolve({ rows: [] }),
    fail: (error) => gate.reject(error),
  };
}

/**
 * A connection out of the pool, played by the test: each query takes the next answer in turn,
 * each release is recorded, and the session's errors and end are events the test emits.
 */
class StandInConnection extends EventEmitter {
  /** The queries the lead sent, in order. */
  readonly sent: SentQuery[] = [];
  /** One entry for each release: whether it destroyed the connection. */
  readonly releases: boolean[] = [];
  readonly #answers: Answer[];

  constructor(answers: Answer[]) {
    super();
    this.#answers = answers;
  }

  query(query: SentQuery): Promise<unknown> {
    this.sent.push(query);
    const answer = this.#answers.shift();
    if (answer === undefined) {
      return Promise.reject(new Error(`the test gave no answer to ${query.text}`));
    }
    return answer();
  }

  release(destroy?: boolean): void {
    this.releases.push(destroy === true);
  }
}

function noLoss(): void {}

const returnsNone: Returning = async () => 0;

function leadOnStandIn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
  returning: Returning = returnsNone,
): Promise<LeadLock | null> {
  // The lead uses a connection's query, release and events alone, and the stand-in has them.
  return leadOn(connection as unknown as PoolClient, onLost, returning);
}

/** A lead the test counts on having on the stand-in: no lead taken is an error. */
async function heldOn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
  returning: Returning = returnsNone,
): Promise<LeadLock> {
  const lead = await leadOnStandIn(connection, onLost, returning);
  if (lead === null) {
    throw new Error('the lead was not taken');
  }
  return lead;
}

/** A return held until the test answers or fails it; each call is kept. */
function heldReturning(): {
  returning: Returning;
  calls: ReturnCall[];
  answer: (count: number) => void;
  fail: (error: Error) => void;
} {
  const held = Promise.withResolvers<number>();
  const calls: ReturnCall[] = [];
  return {
    returning: (client, exceptIds) => {
      calls.push({ client, exceptIds });
      return held.promise;
    },
    calls,
    answer: (count) => held.resolve(count),
    fail: (error) => held.reject(error),
  };
}

/** Reads whether the promise has settled; the reading handles its rejection. */
function stateOf(promise: Promise<unknown>): () => 'pending' | 'fulfilled' | 'rejected' {
  let state: 'pending' | 'fulfilled' | 'rejected' = 'pending';
  void promise.then(
    () => {
      state = 'fulfilled';
    },
    () => {
      state = 'rejected';
    },
  );
  return () => state;
}

/** The texts of the queries the lead sent, in order. */
function textsOf(connection: StandInConnection): string[] {
  return connection.sent.map((query) => query.text);
}

/** The ways a return under way ends by something other than its answer, with its words. */
const CUT_ENDS: readonly [
  string,
  (lead: LeadLock, connection: StandInConnection) => Promise<void>,
  string,
][] = [
  [
    'its limit',
    async () => {
      await vi.advanceTimersByTimeAsync(RETURN_LIMIT_MS);
    },
    PAST_LIMIT,
  ],
  [
    'a release',
    async (lead) => {
      await lead.release();
    },
    GIVEN_UP,
  ],
  [
    "the session's end",
    async (_, connection) => {
      connection.emit('end');
    },
    `${SESSION_ENDED}: the connection ended`,
  ],
];

describe('the lead on a connection of its own', () => {
  test('a second release while the first unlocks waits for the first', async () => {
    const unlock = heldAnswer();
    const connection = new StandInConnection([lockGiven, unlock.answer]);
    const lead = await heldOn(connection);
    const first = lead.release();
    let isSecondDone = false;
    const second = lead.release().then(() => {
      isSecondDone = true;
    });
    await nextTurn();
    expect(isSecondDone).toBe(false);
    unlock.open();
    await Promise.all([first, second]);
    expect(isSecondDone).toBe(true);
    expect(connection.releases).toEqual([true]);
  });

  test("the session's end gives the connection back, then is a loss in the first error's words", async () => {
    const losses: string[] = [];
    const releasesAtLoss: boolean[][] = [];
    const connection = new StandInConnection([lockGiven]);
    const lead = await heldOn(connection, (reason) => {
      losses.push(reason);
      releasesAtLoss.push([...connection.releases]);
    });
    connection.emit('error', new Error('the first fault'));
    connection.emit('error', new Error('the second fault'));
    connection.emit('end');
    expect(losses).toEqual(['the first fault']);
    expect(releasesAtLoss).toEqual([[true]]);
    expect(lead.isHeld()).toBe(false);
    await lead.release();
    expect(connection.releases).toEqual([true]);
  });

  test('a session that ends with no error is lost because the connection ended', async () => {
    const losses: string[] = [];
    const connection = new StandInConnection([lockGiven]);
    await heldOn(connection, (reason) => losses.push(reason));
    connection.emit('end');
    expect(losses).toEqual(['the connection ended']);
  });

  test.each([
    ['a failure of the query', 'the server went away'],
    ["the driver's time limit on the answer", 'Query read timeout'],
  ])('the lock not asked for, by %s, destroys the connection and says why', async (_, words) => {
    const fault = new Error(words);
    const connection = new StandInConnection([failed(fault)]);
    const taking = leadOnStandIn(connection);
    await expect(taking).rejects.toThrow(`could not ask for the lead of the queue: ${words}`);
    await expect(taking).rejects.toHaveProperty('cause', fault);
    expect(connection.releases).toEqual([true]);
  });

  test('a lock not given gives the connection back whole', async () => {
    const connection = new StandInConnection([lockNotGiven]);
    expect(await leadOnStandIn(connection)).toBeNull();
    expect(connection.releases).toEqual([false]);
  });

  test("the lock's two queries each carry the limit on their answer", async () => {
    const connection = new StandInConnection([lockGiven, unlocked]);
    const lead = await heldOn(connection);
    await lead.release();
    expect(connection.sent.map((query) => query.query_timeout)).toEqual([
      LEAD_QUERY_LIMIT_MS,
      LEAD_QUERY_LIMIT_MS,
    ]);
  });

  test('a failed unlock still gives the lead up and destroys the connection', async () => {
    const connection = new StandInConnection([
      lockGiven,
      failed(new Error('the server went away')),
    ]);
    const lead = await heldOn(connection);
    await lead.release();
    expect(lead.isHeld()).toBe(false);
    expect(connection.releases).toEqual([true]);
  });

  test('a session that ends while the release unlocks is not a loss', async () => {
    const losses: string[] = [];
    const unlock = heldAnswer();
    const connection = new StandInConnection([lockGiven, unlock.answer]);
    const lead = await heldOn(connection, (reason) => losses.push(reason));
    const releasing = lead.release();
    unlock.fail(new Error('terminating connection due to administrator command'));
    connection.emit('end');
    await releasing;
    expect(losses).toEqual([]);
    expect(connection.releases).toEqual([true]);
  });
});

describe("the lead's return of the jobs left running", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("a return that answers runs on the lead's own connection, gives the count and keeps the lead, which a release then unlocks", async () => {
    const held = heldReturning();
    const connection = new StandInConnection([lockGiven, unlocked]);
    const lead = await heldOn(connection, noLoss, held.returning);
    const returning = lead.returnAbandoned();
    held.answer(2);
    expect(await returning).toBe(2);
    expect(held.calls).toHaveLength(1);
    expect(held.calls[0]?.client).toBe(connection);
    expect(lead.isHeld()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await lead.release();
    expect(textsOf(connection)).toEqual([
      expect.stringContaining('pg_try_advisory_lock'),
      expect.stringContaining('pg_advisory_unlock'),
    ]);
    expect(connection.releases).toEqual([true]);
  });

  test('returning gets the ids the caller gave at its call, and none when it gave none', async () => {
    const held = heldReturning();
    const lead = await heldOn(new StandInConnection([lockGiven]), noLoss, held.returning);
    const ids = [3, 5];
    const returning = lead.returnAbandoned(ids);
    // Changed while the return is out.
    ids.push(7);
    held.answer(0);
    await returning;
    await lead.returnAbandoned();
    expect(held.calls.map((call) => call.exceptIds)).toEqual([[3, 5], []]);
  });

  test.each([
    [
      'rejects',
      (fault: Error): Returning =>
        async () => {
          throw fault;
        },
    ],
    [
      'throws instead of giving a promise',
      (fault: Error): Returning =>
        () => {
          throw fault;
        },
    ],
  ])('a returning that %s fails the return with its error and keeps the lead', async (_, made) => {
    const fault = new Error('the database refused the return');
    const lead = await heldOn(new StandInConnection([lockGiven]), noLoss, made(fault));
    await expect(lead.returnAbandoned()).rejects.toBe(fault);
    expect(lead.isHeld()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a return that does not answer within its limit ends the session with no unlock, and no loss is told', async () => {
    const losses: string[] = [];
    const held = heldReturning();
    const connection = new StandInConnection([lockGiven, unlocked]);
    const lead = await heldOn(connection, (reason) => losses.push(reason), held.returning);
    const returning = lead.returnAbandoned();
    const state = stateOf(returning);
    await vi.advanceTimersByTimeAsync(RETURN_LIMIT_MS - 1);
    expect(state()).toBe('pending');
    expect(lead.isHeld()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await expect(returning).rejects.toThrow(PAST_LIMIT);
    expect(lead.isHeld()).toBe(false);
    expect(connection.releases).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
    // The end of the session the lead destroyed.
    connection.emit('end');
    expect(losses).toEqual([]);
    await lead.release();
    expect(textsOf(connection)).toEqual([expect.stringContaining('pg_try_advisory_lock')]);
    expect(connection.releases).toEqual([true]);
  });

  test('a release while the return is out ends the session with no unlock, and the return fails', async () => {
    const held = heldReturning();
    // An unlock would be answered: the row reads that none is sent.
    const connection = new StandInConnection([lockGiven, unlocked]);
    const lead = await heldOn(connection, noLoss, held.returning);
    const returning = lead.returnAbandoned();
    const refused = expect(returning).rejects.toThrow(GIVEN_UP);
    await lead.release();
    await refused;
    expect(textsOf(connection)).toEqual([expect.stringContaining('pg_try_advisory_lock')]);
    expect(connection.releases).toEqual([true]);
    expect(lead.isHeld()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("the session's end while the return is out fails it, and is a loss told once in the first error's words", async () => {
    const losses: string[] = [];
    const held = heldReturning();
    const connection = new StandInConnection([lockGiven]);
    const lead = await heldOn(connection, (reason) => losses.push(reason), held.returning);
    const returning = lead.returnAbandoned();
    const refused = expect(returning).rejects.toThrow(`${SESSION_ENDED}: the first fault`);
    connection.emit('error', new Error('the first fault'));
    connection.emit('end');
    await refused;
    expect(losses).toEqual(['the first fault']);
    expect(connection.releases).toEqual([true]);
    expect(lead.isHeld()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(
    CUT_ENDS.flatMap(([name, end, words]) =>
      (['fulfils', 'rejects'] as const).map((late) => [name, late, end, words] as const),
    ),
  )(
    'a return ended by %s whose transaction then %s leaves no rejection unhandled',
    async (_, late, end, words) => {
      const held = heldReturning();
      const connection = new StandInConnection([lockGiven]);
      const lead = await heldOn(connection, noLoss, held.returning);
      const rejections = await unhandledDuring(async () => {
        const returning = lead.returnAbandoned();
        const refused = expect(returning).rejects.toThrow(words);
        await end(lead, connection);
        await refused;
        if (late === 'fulfils') {
          held.answer(1);
        } else {
          held.fail(new Error('the transaction failed late'));
        }
      });
      expect(rejections).toEqual([]);
      expect(lead.isHeld()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each([
    [
      'a release',
      async (lead: LeadLock): Promise<void> => {
        await lead.release();
      },
    ],
    [
      'a loss',
      async (_: LeadLock, connection: StandInConnection): Promise<void> => {
        connection.emit('end');
      },
    ],
  ])('after %s a return is refused before it begins', async (_, end) => {
    const held = heldReturning();
    const connection = new StandInConnection([lockGiven, unlocked]);
    const lead = await heldOn(connection, noLoss, held.returning);
    await end(lead, connection);
    await expect(lead.returnAbandoned()).rejects.toThrow('the lead is not held');
    expect(held.calls).toEqual([]);
  });

  test('a second return while one is out is refused, and one may begin after the first has ended', async () => {
    const held = heldReturning();
    const lead = await heldOn(new StandInConnection([lockGiven]), noLoss, held.returning);
    const first = lead.returnAbandoned();
    await expect(lead.returnAbandoned()).rejects.toThrow('a return is already under way');
    expect(held.calls).toHaveLength(1);
    held.answer(3);
    expect(await first).toBe(3);
    expect(await lead.returnAbandoned()).toBe(3);
    expect(held.calls).toHaveLength(2);
    expect(lead.isHeld()).toBe(true);
  });

  test('a return the server failed, then a release whose unlock fails, destroys the connection once and tells no loss', async () => {
    const losses: string[] = [];
    const ended = new Error('terminating connection due to administrator command');
    const connection = new StandInConnection([lockGiven, failed(ended)]);
    const failing: Returning = async () => {
      throw ended;
    };
    const lead = await heldOn(connection, (reason) => losses.push(reason), failing);
    await expect(lead.returnAbandoned()).rejects.toBe(ended);
    const releasing = lead.release();
    connection.emit('end');
    await releasing;
    expect(connection.releases).toEqual([true]);
    expect(losses).toEqual([]);
  });
});
