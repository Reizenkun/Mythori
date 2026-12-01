import { and, desc, eq, isNull, ne, type SQL } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import type { JobStatus, NewJob, QueueStore } from '../types/queue.ts';

// A superseded job was split into others: it no longer stands for its key.
const SUPERSEDED: JobStatus = 'superseded';

// They block a new job of their key, and a requeue opens them again in place.
const CLOSED_STATUSES: readonly JobStatus[] = ['done', 'failed', 'cancelled'];

type Querier = Database | Transaction;

/** The jobs of the key that still stand for it: every one but the superseded. */
function standingJobsOf(job: NewJob): SQL | undefined {
  const projectId = job.projectId ?? null;
  const sameProject = projectId === null ? isNull(jobs.projectId) : eq(jobs.projectId, projectId);
  return and(
    eq(jobs.workspaceId, job.workspaceId),
    sameProject,
    eq(jobs.kind, job.kind),
    eq(jobs.scope, job.scope),
    ne(jobs.status, SUPERSEDED),
  );
}

function keyText(job: NewJob): string {
  const project = job.projectId ?? 'none';
  return `workspace ${job.workspaceId}, project ${project}, kind ${job.kind}, scope ${job.scope}`;
}

async function newestStandingId(querier: Querier, job: NewJob): Promise<number | undefined> {
  const [newest] = await querier
    .select({ id: jobs.id })
    .from(jobs)
    .where(standingJobsOf(job))
    .orderBy(desc(jobs.id))
    .limit(1);
  return newest?.id;
}

/** Inserts the job as queued and returns its id; when another got in first, that one's id. */
async function insertOrFind(querier: Querier, job: NewJob, createdAt: Date): Promise<number> {
  const [inserted] = await querier
    .insert(jobs)
    .values({
      workspaceId: job.workspaceId,
      projectId: job.projectId ?? null,
      kind: job.kind,
      scope: job.scope,
      priority: job.priority,
      status: 'queued',
      basis: job.basis ?? null,
      createdAt,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  if (inserted !== undefined) {
    return inserted.id;
  }
  // The unique index of the active jobs refused the row: another enqueue of the key got in
  // between the look and the insert.
  const winner = await newestStandingId(querier, job);
  if (winner === undefined) {
    throw new Error(`a job of ${keyText(job)} was refused as a second one, yet none is there`);
  }
  return winner;
}

export async function enqueue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  const standing = await newestStandingId(store.db, job);
  if (standing !== undefined) {
    return standing;
  }
  return insertOrFind(store.db, job, createdAt);
}

export function requeue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  return store.db.transaction(async (transaction) => {
    // Locked, so that the status acted on below is the one this transaction read.
    const [newest] = await transaction
      .select({ id: jobs.id, status: jobs.status })
      .from(jobs)
      .where(standingJobsOf(job))
      .orderBy(desc(jobs.id))
      .limit(1)
      .for('update');
    if (newest === undefined) {
      return insertOrFind(transaction, job, createdAt);
    }
    const isClosed = CLOSED_STATUSES.includes(newest.status);
    if (!isClosed) {
      return newest.id;
    }
    await transaction
      .update(jobs)
      .set({
        status: 'queued',
        attempts: 0,
        errorClass: null,
        finishedAt: null,
        basis: job.basis ?? null,
        checkpoint: null,
      })
      .where(eq(jobs.id, newest.id));
    return newest.id;
  });
}
