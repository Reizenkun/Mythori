import { randomUUIDv7 } from 'node:crypto';
import { asc, eq, type SQLWrapper, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { jobAttempts, jobs, runs, workspaces } from '../../database/index.ts';
import type { HeldLock, TestDatabase } from '../../test-database/index.ts';
import { heldLock, openTestDatabase } from '../../test-database/index.ts';
import { LEAD_LOCK_KEY } from '../store/lead/lead-lock.ts';
import type { Claimed, Job, NewJob, Queue } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';

/** A lease no test outlives unless it moves the clock past it. */
export const LEASE_MS = 60_000;

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
export const LOCK_NOT_AVAILABLE = '55P03';

/** A node of a plan as PostgreSQL's explain writes it in JSON, with the nodes under it. */
interface ExplainedNode {
  'Node Type': string;
  'Index Name'?: string;
  Plans?: ExplainedNode[];
}

let opened: TestDatabase | undefined;

/** For beforeAll: a migrated database of the test file's own, with a second workspace. */
export async function openQueueDatabase(): Promise<QueueDatabase> {
  // Recorded before the insert: when the insert fails, closeQueueDatabase still closes it.
  opened = await openTestDatabase();
  const { db, userId, workspaceId } = opened;
  const otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
  const job = (kind: string, scope: string, more: Partial<NewJob> = {}): NewJob => ({
    workspaceId,
    kind,
    scope,
    ...more,
  });
  return { db, userId, workspaceId, otherWorkspaceId, job };
}

/** For afterAll: stops the server and removes its folder. */
export async function closeQueueDatabase(): Promise<void> {
  await opened?.close();
}

/** For beforeEach: no job and no attempt is left; the user, both workspaces and projects stay. */
export async function emptyQueue(db: Database): Promise<void> {
  await db.execute(sql`truncate ${jobs} restart identity cascade`);
}

export async function jobRow(db: Database, id: number): Promise<Job> {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (row === undefined) {
    throw new Error(`there is no job ${id}`);
  }
  return row;
}

/** Every attempt, the first started first. */
export async function attemptRows(db: Database): Promise<(typeof jobAttempts.$inferSelect)[]> {
  return await db.select().from(jobAttempts).orderBy(asc(jobAttempts.startedAt));
}

/** The record of one attempt; throws when there is none. */
export async function attemptOf(
  db: Database,
  attemptId: string,
): Promise<typeof jobAttempts.$inferSelect> {
  const [row] = await db.select().from(jobAttempts).where(eq(jobAttempts.attemptId, attemptId));
  if (row === undefined) {
    throw new Error(`there is no attempt ${attemptId}`);
  }
  return row;
}

/**
 * The job's row locked by a transaction of another connection, for update unless another strength
 * is given, until released: heldLock says for how long at most, and a test whose code waits for
 * the row more than once gives a longer hold. Release it in a finally.
 */
export function heldRow(
  db: Database,
  jobId: number,
  options: { strength?: 'update' | 'key share'; heldAfterWaitMs?: number } = {},
): HeldLock<void> {
  const { strength = 'update', heldAfterWaitMs } = options;
  return heldLock(
    db,
    async (transaction) => {
      await transaction.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).for(strength);
    },
    { heldAfterWaitMs },
  );
}

/**
 * The run's row locked for update, as an end locks it, by a transaction of another connection,
 * until released or ended. `release` lets the holder commit with nothing written; `end` lets it
 * write the run ended, then commit. Release it in a finally.
 */
export function heldRun(db: Database, runId: number): HeldLock<void> & { end: () => void } {
  let isEnded = false;
  const held = heldLock(
    db,
    async (transaction) => {
      await transaction.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for('update');
    },
    {
      beforeCommit: async (transaction) => {
        if (isEnded) {
          await transaction.update(runs).set({ state: 'ended' }).where(eq(runs.id, runId));
        }
      },
    },
  );
  const end = (): void => {
    isEnded = true;
    held.release();
  };
  return { ...held, end };
}

/** A claim of any job with the usual lease that the test counts on: no job taken is an error. */
export async function claimOne(queue: Queue, worker = 'w'): Promise<Claimed> {
  const claimed = await queue.claim(worker, {}, LEASE_MS);
  if (claimed === null) {
    throw new Error(`${worker} took no job`);
  }
  return claimed;
}

/**
 * Returns the jobs left running as the next leader does: takes the lead, returns every running job
 * but those left out, and gives the lead up, also when the return failed. Gives how many jobs were
 * returned. Throws when the lead is not free.
 */
export async function returnedByLead(
  queue: Queue,
  exceptIds: readonly number[] = [],
): Promise<number> {
  // Copied at the call: the lead is taken before the return reads the list.
  const leftOut = [...exceptIds];
  const lead = await queue.takeLead(() => {});
  if (lead === null) {
    throw new Error('the lead was not free');
  }
  try {
    const returned = await lead.returnAbandoned(leftOut);
    return returned.length;
  } finally {
    await lead.release();
  }
}

function nodesOf(explained: ExplainedNode): { node: string; index: string | null }[] {
  const nodes = [{ node: explained['Node Type'], index: explained['Index Name'] ?? null }];
  for (const child of explained.Plans ?? []) {
    nodes.push(...nodesOf(child));
  }
  return nodes;
}

/**
 * Every node of the query's plan, with the index it reads. The plan is made with sequential
 * scans turned off: on a test's few rows the planner reads the whole table whatever the indexes,
 * and the question is whether an index can serve the query.
 */
export function planOf(
  db: Database,
  query: SQLWrapper,
): Promise<{ node: string; index: string | null }[]> {
  return db.transaction(async (transaction) => {
    // Set for this transaction only: the connection goes back to the pool as it was.
    await transaction.execute(sql`set local enable_seqscan = off`);
    const result = await transaction.execute<{ 'QUERY PLAN': { Plan: ExplainedNode }[] }>(
      sql`explain (format json) ${query.getSQL()}`,
    );
    const explained = result.rows[0]?.['QUERY PLAN'][0];
    if (explained === undefined) {
      throw new Error('explain gave no plan');
    }
    return nodesOf(explained.Plan);
  });
}

/** What PostgreSQL says to a session that pg_terminate_backend ends. */
export const SERVER_ENDED = 'terminating connection due to administrator command';

/** The process ids of the sessions that hold the lead's advisory lock, as the server lists them. */
export async function leadSessions(db: Database): Promise<number[]> {
  // A lock of a bigint key is listed with its high half as classid and its low half as objid.
  const result = await db.execute<{ pid: number }>(
    sql`select pid from pg_locks where locktype = 'advisory' and granted and objsubid = 1
      and ((classid::bigint << 32) | objid::bigint) = ${LEAD_LOCK_KEY}::bigint`,
  );
  return result.rows.map((row) => row.pid);
}

/** The process id of the one session that holds the lead; throws unless exactly one does. */
export async function leadSession(db: Database): Promise<number> {
  const sessions = await leadSessions(db);
  const [session] = sessions;
  if (sessions.length !== 1 || session === undefined) {
    throw new Error(`the lead is held by ${sessions.length} sessions, not by one`);
  }
  return session;
}
