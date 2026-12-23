import { setTimeout as delay } from 'node:timers/promises';
import { databaseOn, jobs, ownConnection } from '@mythori/data/database/index.ts';
import { createEventStore, EventHub } from '@mythori/data/events/index.ts';
import type { JobKind } from '@mythori/data/queue/index.ts';
import { createQueue } from '@mythori/data/queue/index.ts';
import { createRunControl } from '@mythori/data/runs/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { eq, sql } from 'drizzle-orm';

/** A job as the snapshot lists it and as its fleeting events carry it. */
type JobIdentity = RunSnapshot['jobsAtWork'][number];

const KIND = 'check';
const POLL_MS = 10;
// Far past any test: the job stands as one whose worker still holds it.
const LONG_LEASE_MS = 600_000;

/**
 * The kind of the test's jobs. Its works wait until the test lets them through, and are then done.
 * A work that is aborted, or whose run is paused or stopping, hands its job back at its next look,
 * as a job of many calls does between two of them. `signals` holds the signal of each work that
 * was entered.
 */
export function heldKind(): { kind: JobKind; signals: AbortSignal[]; letThrough: () => void } {
  const signals: AbortSignal[] = [];
  let isLetThrough = false;
  const kind: JobKind = {
    name: KIND,
    role: 'junior',
    work: async ({ signal, shouldHandBack }) => {
      signals.push(signal);
      while (!isLetThrough) {
        if (signal.aborted || shouldHandBack()) {
          return { kind: 'handBack' };
        }
        await delay(POLL_MS);
      }
      return { kind: 'done', write: async () => undefined };
    },
  };
  return {
    kind,
    signals,
    letThrough: () => {
      isLetThrough = true;
    },
  };
}

/** Puts a job of the test's kind into the queue. */
export async function addJob(database: TestDatabase, scope: string): Promise<JobIdentity> {
  const { db, workspaceId } = database;
  const id = await createQueue(db).enqueue({ workspaceId, kind: KIND, scope });
  return { id, kind: KIND, scope };
}

export async function statusOf(database: TestDatabase, { id }: JobIdentity): Promise<string> {
  const rows = await database.db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, id));
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`job ${id} is gone`);
  }
  return row.status;
}

/**
 * A paused run with one job at work, left there by a worker that is no more: the job is claimed
 * under a name no program has. The run's events go to a hub of its own, which no stream follows.
 */
export async function jobLeftAtWork(
  database: TestDatabase,
): Promise<{ job: JobIdentity; runId: number }> {
  const { db, userId, workspaceId } = database;
  const control = createRunControl({ db, hub: new EventHub(createEventStore(db)) });
  const job = await addJob(database, 'left');
  const run = await control.start({ workspaceId, startedBy: userId });
  const claimed = await createQueue(db).claim('gone', {}, LONG_LEASE_MS, run.id);
  if (claimed?.job.id !== job.id) {
    throw new Error(`the claim gave job ${claimed?.job.id}, not ${job.id}`);
  }
  await control.pause(workspaceId);
  return { job, runId: run.id };
}

/**
 * Locks the job's row in a transaction of a connection of its own, until the function it gives is
 * called: whoever writes the row waits. A second call of that function does nothing.
 */
export async function lockRow(
  database: TestDatabase,
  { id }: JobIdentity,
): Promise<() => Promise<void>> {
  const client = await ownConnection(database.db);
  const session = databaseOn(client);
  let ending: Promise<void> | null = null;
  const end = async (): Promise<void> => {
    try {
      await session.execute(sql`rollback`);
    } finally {
      client.release();
    }
  };
  const unlock = (): Promise<void> => {
    ending ??= end();
    return ending;
  };
  try {
    await session.execute(sql`begin`);
    await session.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id)).for('update');
  } catch (error) {
    await unlock();
    throw error;
  }
  return unlock;
}
