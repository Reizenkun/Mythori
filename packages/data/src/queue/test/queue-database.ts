import { randomUUIDv7 } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { jobAttempts, jobs, workspaces } from '../../database/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';
import type { Job, NewJob } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';

/** A lease no test outlives unless it moves the clock past it. */
export const LEASE_MS = 60_000;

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
  return { db, workspaceId, otherWorkspaceId, job };
}

/** For afterAll: stops the server and removes its folder. */
export async function closeQueueDatabase(): Promise<void> {
  await opened?.close();
}

/** For beforeEach: no job and no attempt is left; the user and both workspaces stay. */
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
