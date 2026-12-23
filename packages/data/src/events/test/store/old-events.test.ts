import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { events, ownConnection, takenConnections, workspaces } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { createEventStore } from '../../store/event-store.ts';
import { OLD_EVENTS_ANSWER_LIMIT_MS, removeOldEvents } from '../../store/old-events.ts';

// How long a test waits for a session of the server to end, and for what it asked of the removal.
// Each is over in seconds on a quiet machine; the server's own limit is 4 s of it.
const SESSION_WAIT_LIMIT_MS = 30_000;
const SETTLE_LIMIT_MS = 30_000;
const SESSION_POLL_MS = 20;
// Longer than the waits of one test together, so that a wait that ran out says what it waited for.
const REMOVAL_TEST_TIMEOUT_MS = 120_000;

/** The SQLSTATE of a statement the server ended by the limit set for it. */
const QUERY_CANCELED = '57014';

// Ages of an event, as intervals of the server. The two at the edge of the 168 hours an event is
// kept stand a minute from it: a test takes less from its insert to the removal.
const MONTH = '30 days';
const HOUR = '1 hour';
const PAST_THE_EDGE = '168 hours 1 minute';
const INSIDE_THE_EDGE = '167 hours 59 minutes';
const NOW = '0 hours';

// Taken before any test fakes the timers.
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;

let database: TestDatabase;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;

/** Stores an event of each age, one after another: their ids follow the order given, from 1. */
async function storeAged(ages: readonly string[], owner = workspaceId): Promise<void> {
  const payload = { id: 7, kind: 'translate', scope: 'scene', code: 'timeout', isFinal: false };
  const event = { workspaceId: owner, channel: WORK_CHANNEL, type: 'job.failed', payload };
  for (const age of ages) {
    await db.insert(events).values({ ...event, createdAt: sql`now() - ${age}::interval` });
  }
}

async function idsLeft(): Promise<number[]> {
  const rows = await db.select({ id: events.id }).from(events).orderBy(events.id);
  return rows.map((row) => row.id);
}

/** What the promise gives; throws when it does not settle in time. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = realSetTimeout(() => {
    late.reject(new Error(`${what} did not come within ${SETTLE_LIMIT_MS} ms`));
  }, SETTLE_LIMIT_MS);
  try {
    return await Promise.race([promise, late.promise]);
  } finally {
    realClearTimeout(timer);
  }
}

/** The error the promise rejects with; throws when it is taken, or not settled in time. */
async function refusalOf(promise: Promise<unknown>): Promise<Error> {
  const refused = promise.then(
    () => {
      throw new Error('the call was not refused');
    },
    (error: unknown) => error as Error,
  );
  return within(refused, 'the refusal');
}

/**
 * Resolves once the server has no session of this process id. Asked for by its id and not by its
 * state: a session can hold a query it has not read yet, or have told of a failure before it shows
 * the state the failure left it in.
 */
async function untilSessionEnds(watcher: PoolClient, processId: number): Promise<void> {
  const deadline = performance.now() + SESSION_WAIT_LIMIT_MS;
  while (performance.now() < deadline) {
    // Inside a transaction the server shows the sessions as they were at its first look.
    await watcher.query('select pg_stat_clear_snapshot()');
    const found = await watcher.query('select from pg_stat_activity where pid = $1', [processId]);
    if (found.rowCount === 0) {
      return;
    }
    await delay(SESSION_POLL_MS);
  }
  throw new Error(`the removal's session had not ended after ${SESSION_WAIT_LIMIT_MS} ms`);
}

/** Runs the work while a connection of its own holds the whole table of events locked. */
async function withEventsLocked(work: (holder: PoolClient) => Promise<void>): Promise<void> {
  const holder = await ownConnection(db);
  try {
    await holder.query('begin; lock table events in access exclusive mode');
    await work(holder);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
}

function isRemoval(asked: string | { query_timeout?: number } | undefined): boolean {
  return typeof asked === 'object' && asked.query_timeout === OLD_EVENTS_ANSWER_LIMIT_MS;
}

/**
 * Resolves as the next query with the removal's limit is handed to the driver, which has set its
 * timer by then: gives the server's process id of the session it goes to.
 */
function removalSent(): Promise<number> {
  const sent = Promise.withResolvers<number>();
  const query: (...given: never[]) => unknown = pg.Client.prototype.query;
  function watched(this: pg.Client, ...given: never[]): unknown {
    const answer = Reflect.apply(query, this, given);
    if (isRemoval(given[0])) {
      // The driver keeps the id there; its types leave it out.
      sent.resolve(Reflect.get(this, 'processID'));
    }
    return answer;
  }
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(watched as never);
  return within(sent.promise, 'the removal with its limit');
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: database.userId });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.execute(sql`truncate ${events} restart identity`);
}, TEST_DATABASE_TIMEOUT_MS);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the old events', { timeout: REMOVAL_TEST_TIMEOUT_MS }, () => {
  test('of an empty table are none: it stays empty, and the connection goes back', async () => {
    const taken = takenConnections(db);
    await removeOldEvents(db);
    expect(await idsLeft()).toEqual([]);
    expect(takenConnections(db)).toBe(taken);
  });

  test('leave the newest one when all are old, and the bounds name it alone', async () => {
    await storeAged([MONTH, MONTH, MONTH, MONTH, MONTH]);
    await removeOldEvents(db);
    expect(await idsLeft()).toEqual([5]);
    expect(await createEventStore(db).bounds()).toEqual({ oldest: 5, newest: 5 });
  });

  test.each([
    { what: 'the only event stays, however old', ages: [MONTH], left: [1] },
    {
      what: 'those before the first young one go',
      ages: [MONTH, MONTH, MONTH, HOUR, HOUR],
      left: [4, 5],
    },
    {
      what: 'an old one after a young one stays: no hole is made',
      ages: [MONTH, HOUR, MONTH, HOUR],
      left: [2, 3, 4],
    },
    { what: 'none goes when the first is young', ages: [HOUR, MONTH, HOUR], left: [1, 2, 3] },
  ])('$what', async ({ ages, left }) => {
    await storeAged(ages);
    await removeOldEvents(db);
    expect(await idsLeft()).toEqual(left);
  });

  test("are older than 168 hours by the database's clock, whatever the program's says", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2001, 0, 1) });
    await storeAged([PAST_THE_EDGE, INSIDE_THE_EDGE, NOW]);
    await removeOldEvents(db);
    expect(new Date().getUTCFullYear()).toBe(2001);
    expect(await idsLeft()).toEqual([2, 3]);
  });

  test('leave one newest event for the whole table, not one for each workspace', async () => {
    await storeAged([MONTH, MONTH]);
    await storeAged([MONTH], otherWorkspaceId);
    await removeOldEvents(db);
    expect(await idsLeft()).toEqual([3]);
  });
});

describe('a removal that fails', { timeout: REMOVAL_TEST_TIMEOUT_MS }, () => {
  test('for an answer that does not come is given up at its limit: no connection is left taken, the server ends its session while the lock still stands, and no event goes after', async () => {
    await storeAged([MONTH, MONTH, MONTH, MONTH, MONTH]);
    await withEventsLocked(async (holder) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const sent = removalSent();
      const refused = refusalOf(removeOldEvents(db));
      const processId = await sent;
      // No answer can come before this: only promises ran since the driver set its timer.
      vi.advanceTimersByTime(OLD_EVENTS_ANSWER_LIMIT_MS);
      const refusal = await refused;
      expect(refusal.message).toBe('Query read timeout');
      expect(takenConnections(db)).toBe(taken);
      await untilSessionEnds(holder, processId);
    });
    expect(await idsLeft()).toEqual([1, 2, 3, 4, 5]);
  });

  test("by the server's own limit rejects with the driver's error, its session ends, every event stays, and the next removal works", async () => {
    await storeAged([MONTH, MONTH, MONTH, MONTH, MONTH]);
    await withEventsLocked(async (holder) => {
      // Never moved: neither the driver's limit nor the pool's end of an idle connection comes.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const sent = removalSent();
      const refusal = await refusalOf(removeOldEvents(db));
      expect(refusal).toMatchObject({ code: QUERY_CANCELED });
      expect(takenConnections(db)).toBe(taken);
      await untilSessionEnds(holder, await sent);
    });
    expect(await idsLeft()).toEqual([1, 2, 3, 4, 5]);
    await removeOldEvents(db);
    expect(await idsLeft()).toEqual([5]);
  });

  test("for want of a connection rejects with the database part's error", async () => {
    await expect(removeOldEvents({} as Database)).rejects.toThrow(
      'the database was not opened over a pool of connections',
    );
  });
});
