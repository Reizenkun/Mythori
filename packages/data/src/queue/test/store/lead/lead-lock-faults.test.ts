import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { PoolClient, QueryConfig } from 'pg';
import { describe, expect, test } from 'vitest';
import { LEAD_QUERY_LIMIT_MS, leadOn } from '../../../store/lead/lead-lock.ts';
import type { LeadLock } from '../../../types/lead.ts';

/** What a query of the stand-in connection gets back: an answer, a failure, or a wait. */
type Answer = () => Promise<unknown>;

/** A query as the lead sends it, with the time its answer may take. */
type SentQuery = QueryConfig & { query_timeout?: number };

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

function leadOnStandIn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
): Promise<LeadLock | null> {
  // The lead uses a connection's query, release and events alone, and the stand-in has them.
  return leadOn(connection as unknown as PoolClient, onLost);
}

/** A lead the test counts on having on the stand-in: no lead taken is an error. */
async function heldOn(
  connection: StandInConnection,
  onLost: (reason: string) => void = noLoss,
): Promise<LeadLock> {
  const lead = await leadOnStandIn(connection, onLost);
  if (lead === null) {
    throw new Error('the lead was not taken');
  }
  return lead;
}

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
