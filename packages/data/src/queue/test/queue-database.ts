import { randomUUIDv7 } from 'node:crypto';
import { asc, eq, type SQLWrapper, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { jobAttempts, jobs, workspaces } from '../../database/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';
import type { Job, NewJob } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';

/** A lease no test outlives unless it moves the clock past it. */
export const LEASE_MS = 60_000;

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
