import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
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
// How long a test waits for the driver to see the end of a session.
const SESSION_END_LIMIT_MS = 5000;
/** What PostgreSQL says to a session that pg_terminate_backend ends. */
const SERVER_ENDED = 'terminating connection due to administrator command';

let db: Database;
let pool: Pool;
let queue: Queue;
const leads: LeadLock[] = [];

function noLoss(): void {}

/** The pool the test database was opened over. */
function poolOf(database: Database): Pool {
  const client = '$client' in database ? database.$client : undefined;
  if (!(client instanceof pg.Pool)) {
    throw new Error('the test database was not opened over a pool');
  }
  return client;
}

/** The pool's own count of the connections handed out and not given back. */
function takenCount(): unknown {
  return 'takenCount' in pool ? pool.takenCount : undefined;
}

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
async function leadSessions(): Promise<number[]> {
  // A lock of a bigint key is listed with its high half as classid and its low half as objid.
  const result = await db.execute<{ pid: number }>(
    sql`select pid from pg_locks where locktype = 'advisory' and granted and objsubid = 1
      and ((classid::bigint << 32) | objid::bigint) = ${LEAD_LOCK_KEY}::bigint`,
  );
  return result.rows.map((row) => row.pid);
}

/** The process id of the one session that holds the lead; throws unless exactly one does. */
async function leadSession(): Promise<number> {
  const sessions = await leadSessions();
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

/** Resolves once the pool has ended the connection of the session with this process id. */
function untilConnectionEnded(processId: number): Promise<void> {
  const ended = Promise.withResolvers<void>();
  const onRemove = (client: PoolClient): void => {
    const removedId = 'processID' in client ? client.processID : undefined;
    if (removedId === processId) {
      ended.resolve();
    }
  };
  pool.on('remove', onRemove);
  const waiting = within(ended.promise, SESSION_END_LIMIT_MS, `the end of session ${processId}`);
  return waiting.finally(() => pool.off('remove', onRemove));
}

beforeAll(async () => {
  const database = await openQueueDatabase();
  db = database.db;
  pool = poolOf(db);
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
      expect(pool.waitingCount).toBe(0);
    }
    expect(takenCount()).toBe(1);
  });

  test('a released lead is taken again at once, and its end is not reported as a loss', async () => {
    const losses: string[] = [];
    const first = await heldLead((reason) => losses.push(reason));
    const ended = untilConnectionEnded(await leadSession());
    await first.release();
    expect(first.isHeld()).toBe(false);
    const second = await heldLead();
    expect(second.isHeld()).toBe(true);
    await ended;
    await first.release();
    expect(losses).toEqual([]);
    expect(await leadSessions()).toHaveLength(1);
  });

  test("the server's end of the lead's session is a loss, reported once in the server's words", async () => {
    const losses: string[] = [];
    const lost = Promise.withResolvers<void>();
    const lead = await heldLead((reason) => {
      losses.push(reason);
      lost.resolve();
    });
    await db.execute(sql`select pg_terminate_backend(${await leadSession()}::int)`);
    await within(lost.promise, SESSION_END_LIMIT_MS, 'the loss of the lead');
    expect(lead.isHeld()).toBe(false);
    const next = await heldLead();
    expect(next.isHeld()).toBe(true);
    await lead.release();
    expect(losses).toEqual([SERVER_ENDED]);
  });
});
