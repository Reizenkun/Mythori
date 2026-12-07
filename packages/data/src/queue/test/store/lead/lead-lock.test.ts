import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { ownConnection, takenConnections } from '../../../../database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { LEAD_LOCK_KEY } from '../../../store/lead/lead-lock.ts';
import { createQueue } from '../../../store/queue.ts';
import type { LeadLock } from '../../../types/lead.ts';
import type { Queue } from '../../../types/queue.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../queue-database.ts';

// More takes than the pool has connections: a refused take that kept its connection would leave
// the last ones waiting for one.
const REFUSED_TAKES = 12;
// Past the pool's own 10 s wait for a connection, so that a connection a take kept fails the test
// with the pool's reason, not with the test's timeout.
const LEAD_TEST_TIMEOUT_MS = 20_000;
// How long a test waits for the end of a session, and how often it looks.
const SESSION_END_LIMIT_MS = 5000;
const SESSION_POLL_MS = 5;
// How long a database whose lead was lost may take to close: one that waits for the lead's
// connection ends with the close's own reason after its limit, and one that does not wait is done
// in seconds.
const CLOSE_LIMIT_MS = 30_000;
// A database of the test's own is opened and closed once: the finally awaits the close the test
// started, or starts it when the test did not get there.
const CLOSE_TEST_TIMEOUT_MS = 2 * TEST_DATABASE_TIMEOUT_MS + CLOSE_LIMIT_MS;
/** What PostgreSQL says to a session that pg_terminate_backend ends. */
const SERVER_ENDED = 'terminating connection due to administrator command';

let db: Database;
let queue: Queue;
const leads: LeadLock[] = [];

function noLoss(): void {}

/** A lead the test counts on having: no lead taken is an error. Released after the test. */
async function heldLead(onLost: (reason: string) => void = noLoss): Promise<LeadLock> {
  const lead = await queue.takeLead(onLost);
  if (lead === null) {
    throw new Error('the lead was not taken');
  }
  leads.push(lead);
  return lead;
}

/** The process ids of the sessions that hold the lead's advisory lock, as the server lists them. */
async function leadSessions(on: Database = db): Promise<number[]> {
  // A lock of a bigint key is listed with its high half as classid and its low half as objid.
  const result = await on.execute<{ pid: number }>(
    sql`select pid from pg_locks where locktype = 'advisory' and granted and objsubid = 1
      and ((classid::bigint << 32) | objid::bigint) = ${LEAD_LOCK_KEY}::bigint`,
  );
  return result.rows.map((row) => row.pid);
}

/** The process id of the one session that holds the lead; throws unless exactly one does. */
async function leadSession(on: Database = db): Promise<number> {
  const sessions = await leadSessions(on);
  const [session] = sessions;
  if (sessions.length !== 1 || session === undefined) {
    throw new Error(`the lead is held by ${sessions.length} sessions, not by one`);
  }
  return session;
}

/** The promise's value, or a rejection that names what did not come within the limit. */
async function within<T>(promise: Promise<T>, limitMs: number, what: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(`${what} did not come within ${limitMs} ms`));
  }, limitMs);
  try {
    return await Promise.race([promise, late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves once the server lists no session with this process id; throws after 5 s. */
async function untilSessionEnded(processId: number): Promise<void> {
  const deadline = Date.now() + SESSION_END_LIMIT_MS;
  while (Date.now() < deadline) {
    const result = await db.execute<{ isListed: boolean }>(
      sql`select exists(select 1 from pg_stat_activity where pid = ${processId}::int) as "isListed"`,
    );
    if (result.rows[0]?.isListed === false) {
      return;
    }
    await delay(SESSION_POLL_MS);
  }
  throw new Error(`session ${processId} did not end within ${SESSION_END_LIMIT_MS} ms`);
}

beforeAll(async () => {
  const database = await openQueueDatabase();
  db = database.db;
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterEach(async () => {
  for (const lead of leads.splice(0)) {
    await lead.release();
  }
});

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

describe('takeLead', { timeout: LEAD_TEST_TIMEOUT_MS }, () => {
  test('the first takes the lead, and the second does not', async () => {
    const first = await heldLead();
    expect(first.isHeld()).toBe(true);
    expect(await queue.takeLead(noLoss)).toBeNull();
    expect(await leadSessions()).toHaveLength(1);
  });

  test('takes refused in a row each give their connection back to the pool', async () => {
    await heldLead();
    for (let take = 0; take < REFUSED_TAKES; take += 1) {
      expect(await queue.takeLead(noLoss)).toBeNull();
      expect(takenConnections(db)).toBe(1);
    }
  });

  test('a released lead is taken again at once, and its end is not reported as a loss', async () => {
    const losses: string[] = [];
    const first = await heldLead((reason) => losses.push(reason));
    const session = await leadSession();
    await first.release();
    expect(first.isHeld()).toBe(false);
    const second = await heldLead();
    expect(second.isHeld()).toBe(true);
    await untilSessionEnded(session);
    await first.release();
    expect(losses).toEqual([]);
    expect(await leadSessions()).toHaveLength(1);
  });

  test("the server's end of the lead's session gives its connection back, then is a loss reported once in the server's words", async () => {
    const losses: string[] = [];
    const takenAtLoss: number[] = [];
    const lost = Promise.withResolvers<void>();
    const lead = await heldLead((reason) => {
      losses.push(reason);
      takenAtLoss.push(takenConnections(db));
      lost.resolve();
    });
    const session = await leadSession();
    // Ended over a connection held until the loss is heard, so that the count read at the loss
    // does not hang on which answer the driver reads first: it is this connection, and the lead's
    // while the lead keeps it.
    const ender = await ownConnection(db);
    try {
      await ender.query('select pg_terminate_backend($1::int)', [session]);
      await within(lost.promise, SESSION_END_LIMIT_MS, 'the loss of the lead');
    } finally {
      ender.release();
    }
    expect(takenAtLoss).toEqual([1]);
    expect(lead.isHeld()).toBe(false);
    const next = await heldLead();
    const nextSession = await leadSession();
    expect(takenConnections(db)).toBe(1);
    await lead.release();
    expect(takenConnections(db)).toBe(1);
    expect(next.isHeld()).toBe(true);
    expect(await leadSessions()).toEqual([nextSession]);
    expect(losses).toEqual([SERVER_ENDED]);
  });

  test('a database whose lead was lost closes with no release', {
    timeout: CLOSE_TEST_TIMEOUT_MS,
  }, async () => {
    const database = await openTestDatabase();
    let lead: LeadLock | null = null;
    let closing: Promise<void> | undefined;
    let isClosed = false;
    try {
      const lost = Promise.withResolvers<void>();
      lead = await createQueue(database.db).takeLead(() => lost.resolve());
      if (lead === null) {
        throw new Error('the lead was not taken');
      }
      const session = await leadSession(database.db);
      await database.db.execute(sql`select pg_terminate_backend(${session}::int)`);
      await within(lost.promise, SESSION_END_LIMIT_MS, 'the loss of the lead');
      closing = database.close();
      await within(closing, CLOSE_LIMIT_MS, 'the close of the database');
      isClosed = true;
    } finally {
      // A close that waits for the lead's connection ends by its limit with its own reason, and
      // the release gives the connection back; on the path that closed, the database is closed
      // once.
      if (!isClosed) {
        await lead?.release();
        await (closing ?? database.close());
      }
    }
  });
});
