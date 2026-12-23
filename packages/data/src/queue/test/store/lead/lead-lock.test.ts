import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { databaseOn, jobs, ownConnection, takenConnections } from '../../../../database/index.ts';
import { reasonOf } from '../../../../errors/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { RETURN_STATEMENT_LIMIT_MS } from '../../../store/lead/abandoned.ts';
import { leadOn } from '../../../store/lead/lead-lock.ts';
import { createQueue } from '../../../store/queue.ts';
import type { LeadLock, ReturnedJob, Returning } from '../../../types/lead.ts';
import type { Queue } from '../../../types/queue.ts';
import type { QueueDatabase } from '../../../types/queue-database.ts';
import {
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  leadSession,
  leadSessions,
  openQueueDatabase,
  SERVER_ENDED,
} from '../../queue-database.ts';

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
// How long a row waits for the end of a return it cut.
const RETURN_END_LIMIT_MS = 5000;
// How long a row waits for each step it does not control: a return to come to its gate, the lead's
// session to be seen running a statement the server will end, and the return to end after the
// session's end.
const SLOW_STEP_LIMIT_MS = 30_000;
const GIVEN_UP = 'the lead was given up before the jobs left running were returned';
const SESSION_ENDED = "the lead's session ended before the jobs left running were returned";

let database: QueueDatabase;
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

/** A job of its own scope, taken by a worker that then dies with it. */
async function runningJob(scope: string): Promise<{ id: number; attemptId: string }> {
  const id = await queue.enqueue(database.job('translate', scope));
  const claimed = await claimOne(queue);
  expect(claimed.job.id).toBe(id);
  return { id, attemptId: claimed.attemptId };
}

/**
 * A return that, in a transaction on the lead's connection, sets the job queued and then waits at
 * a gate until the test opens it. Its transactions are kept, for the row to wait for.
 */
function gatedReturning(jobId: number): {
  returning: Returning;
  entered: Promise<void>;
  open: () => void;
  transactions: Promise<ReturnedJob[]>[];
} {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const transactions: Promise<ReturnedJob[]>[] = [];
  const returning: Returning = (client) => {
    const transaction = databaseOn(client).transaction(async (inTransaction) => {
      await inTransaction
        .update(jobs)
        .set({ status: 'queued', attemptId: null, leaseUntil: null })
        .where(eq(jobs.id, jobId));
      entered.resolve();
      await gate.promise;
      return [];
    });
    // A transaction that fails before the gate ends the wait for it with its own error.
    transaction.catch((error: unknown) => entered.reject(error));
    transactions.push(transaction);
    return transaction;
  };
  return { returning, entered: entered.promise, open: () => gate.resolve(), transactions };
}

/** A lead on a connection of the pool with the return given; released after the test. */
async function leadWith(
  returning: Returning,
  onLost: (reason: string) => void = noLoss,
): Promise<LeadLock> {
  const lead = await leadOn(await ownConnection(db), onLost, returning);
  if (lead === null) {
    throw new Error('the lead was not taken');
  }
  leads.push(lead);
  return lead;
}

/** How a return ended: its jobs or its error, and whether the lead was held when it was heard. */
interface ReturnEnd {
  returned?: ReturnedJob[];
  error?: unknown;
  isHeld: boolean;
}

/** A return whose one statement sleeps for ten minutes, in a transaction on the lead's connection. */
const sleeping: Returning = (client) =>
  databaseOn(client).transaction(async (transaction) => {
    await transaction.execute(sql`select pg_sleep(600)`);
    return [];
  });

/** The process id of the connection's session. */
async function processIdOf(client: PoolClient): Promise<number> {
  const result = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  const processId = result.rows[0]?.pid;
  if (processId === undefined) {
    throw new Error('the session gave no process id');
  }
  return processId;
}

/**
 * Resolves once the session is seen running its sleep, on the watcher's connection; throws after
 * SLOW_STEP_LIMIT_MS, or at once with the return's own end when the return ends first.
 */
async function untilSleeping(
  watcher: PoolClient,
  processId: number,
  ends: readonly ReturnEnd[],
): Promise<void> {
  const deadline = Date.now() + SLOW_STEP_LIMIT_MS;
  while (Date.now() < deadline) {
    const [end] = ends;
    if (end !== undefined) {
      const how = 'error' in end ? reasonOf(end.error) : `it returned ${end.returned?.length} jobs`;
      throw new Error(`the return ended before its statement was seen running: ${how}`);
    }
    const activity = await watcher.query<{ state: string | null; query: string }>(
      'select state, query from pg_stat_activity where pid = $1::int',
      [processId],
    );
    const row = activity.rows[0];
    if (row?.state === 'active' && row.query.includes('pg_sleep')) {
      return;
    }
    await delay(SESSION_POLL_MS);
  }
  throw new Error(
    `session ${processId} was not seen running its statement within ${SLOW_STEP_LIMIT_MS} ms`,
  );
}

/** The text of a query as pg's query takes it: a string, or a config that holds it. */
function textOf(sent: unknown): string {
  if (typeof sent === 'string') {
    return sent;
  }
  if (typeof sent === 'object' && sent !== null && 'text' in sent) {
    return String(sent.text);
  }
  throw new Error('a query with no text was sent');
}

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
}, TEST_ROWS_TIMEOUT_MS);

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
    expect(await leadSessions(db)).toHaveLength(1);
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
    const session = await leadSession(db);
    await first.release();
    expect(first.isHeld()).toBe(false);
    const second = await heldLead();
    expect(second.isHeld()).toBe(true);
    await untilSessionEnded(session);
    await first.release();
    expect(losses).toEqual([]);
    expect(await leadSessions(db)).toHaveLength(1);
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
    const session = await leadSession(db);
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
    const nextSession = await leadSession(db);
    expect(takenConnections(db)).toBe(1);
    await lead.release();
    expect(takenConnections(db)).toBe(1);
    expect(next.isHeld()).toBe(true);
    expect(await leadSessions(db)).toEqual([nextSession]);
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

describe("the lead's return of the jobs left running", { timeout: LEAD_TEST_TIMEOUT_MS }, () => {
  test("runs in the lead's own session, gives the jobs returned and keeps the lead", async () => {
    const ids = [(await runningJob('a')).id, (await runningJob('b')).id];
    const { workspaceId } = database;
    const lead = await heldLead();
    const session = await leadSession(db);
    expect(await lead.returnAbandoned()).toEqual([
      { id: ids[0], workspaceId, kind: 'translate', scope: 'a' },
      { id: ids[1], workspaceId, kind: 'translate', scope: 'b' },
    ]);
    for (const id of ids) {
      expect((await jobRow(db, id)).status).toBe('queued');
    }
    // The last statement of the lead's session was the return's commit.
    const activity = await db.execute<{ query: string }>(
      sql`select query from pg_stat_activity where pid = ${session}::int`,
    );
    expect(activity.rows[0]?.query.toLowerCase()).toBe('commit');
    expect(takenConnections(db)).toBe(1);
    expect(lead.isHeld()).toBe(true);
  });

  test('limits its statements and idle waits after its begin, before it locks the running jobs', async () => {
    await runningJob('a');
    const lead = await heldLead();
    // Nothing else queries while the return runs: every query sent meanwhile is the return's.
    const query = vi.spyOn(pg.Client.prototype, 'query');
    let texts: string[];
    let connections: number;
    try {
      expect(await lead.returnAbandoned()).toHaveLength(1);
      // Read before the restore, which clears what the spy kept.
      texts = query.mock.calls.map(([sent]) => textOf(sent));
      connections = new Set(query.mock.contexts).size;
    } finally {
      query.mockRestore();
    }
    expect(connections).toBe(1);
    const begin = texts.indexOf('begin');
    const statementLimit = texts.indexOf(
      `set local statement_timeout = ${RETURN_STATEMENT_LIMIT_MS}`,
    );
    const idleLimit = texts.indexOf(
      `set local idle_in_transaction_session_timeout = ${RETURN_STATEMENT_LIMIT_MS}`,
    );
    const lockRunning = texts.findIndex((text) => text.endsWith('for update'));
    expect(begin).toBeGreaterThan(-1);
    expect(statementLimit).toBeGreaterThan(begin);
    expect(idleLimit).toBeGreaterThan(begin);
    expect(lockRunning).toBeGreaterThan(Math.max(statementLimit, idleLimit));
  });

  test('a lead given up in the middle of its return returns nothing, and its session ends with the lead', {
    timeout: SLOW_STEP_LIMIT_MS + LEAD_TEST_TIMEOUT_MS,
  }, async () => {
    const job = await runningJob('a');
    const gated = gatedReturning(job.id);
    const lead = await leadWith(gated.returning);
    const session = await leadSession(db);
    const returning = lead.returnAbandoned();
    const refused = expect(returning).rejects.toThrow(GIVEN_UP);
    try {
      await within(gated.entered, SLOW_STEP_LIMIT_MS, 'the return to come to its gate');
      await lead.release();
      await within(refused, RETURN_END_LIMIT_MS, 'the end of the return');
      await untilSessionEnded(session);
      expect(await leadSessions(db)).toEqual([]);
      expect(await jobRow(db, job.id)).toMatchObject({
        status: 'running',
        attemptId: job.attemptId,
      });
      expect((await heldLead()).isHeld()).toBe(true);
    } finally {
      gated.open();
      await Promise.allSettled([refused, ...gated.transactions]);
    }
  });

  test("the server's end of the lead's session in the middle of its return fails it, returns nothing, and is a loss told once", {
    timeout: SLOW_STEP_LIMIT_MS + LEAD_TEST_TIMEOUT_MS,
  }, async () => {
    const job = await runningJob('a');
    const losses: string[] = [];
    const gated = gatedReturning(job.id);
    const lead = await leadWith(gated.returning, (reason) => losses.push(reason));
    const session = await leadSession(db);
    const returning = lead.returnAbandoned();
    const refused = expect(returning).rejects.toThrow(`${SESSION_ENDED}: ${SERVER_ENDED}`);
    try {
      await within(gated.entered, SLOW_STEP_LIMIT_MS, 'the return to come to its gate');
      await db.execute(sql`select pg_terminate_backend(${session}::int)`);
      await within(refused, RETURN_END_LIMIT_MS, 'the end of the return');
      expect(losses).toEqual([SERVER_ENDED]);
      expect(lead.isHeld()).toBe(false);
      expect(await jobRow(db, job.id)).toMatchObject({
        status: 'running',
        attemptId: job.attemptId,
      });
    } finally {
      gated.open();
      await Promise.allSettled([refused, ...gated.transactions]);
    }
  });

  test("the server's end of the lead's session during a statement of its return is told in the server's words", {
    timeout: 2 * SLOW_STEP_LIMIT_MS + LEAD_TEST_TIMEOUT_MS,
  }, async () => {
    const losses: string[] = [];
    const watcher = await ownConnection(db);
    const ends: ReturnEnd[] = [];
    let processId: number | undefined;
    let returned: Promise<void> | undefined;
    try {
      // Used once before the return: the row opens no connection while it watches.
      await watcher.query('select 1');
      const client = await ownConnection(db);
      processId = await processIdOf(client);
      const lead = await leadOn(client, (reason) => losses.push(reason), sleeping);
      if (lead === null) {
        throw new Error('the lead was not taken');
      }
      leads.push(lead);
      returned = lead.returnAbandoned().then(
        (jobsReturned) => {
          ends.push({ returned: jobsReturned, isHeld: lead.isHeld() });
        },
        (error: unknown) => {
          ends.push({ error, isHeld: lead.isHeld() });
        },
      );
      await untilSleeping(watcher, processId, ends);
      await watcher.query('select pg_terminate_backend($1::int)', [processId]);
      await within(returned, SLOW_STEP_LIMIT_MS, 'the end of the return');
      expect(ends).toHaveLength(1);
      expect(ends[0]?.error).toHaveProperty('message', `${SESSION_ENDED}: ${SERVER_ENDED}`);
      expect(ends[0]?.isHeld).toBe(false);
      expect(losses).toEqual([SERVER_ENDED]);
      expect((await heldLead()).isHeld()).toBe(true);
    } finally {
      if (processId !== undefined) {
        await watcher.query('select pg_terminate_backend($1::int)', [processId]);
      }
      await returned;
      watcher.release();
    }
  });
});
