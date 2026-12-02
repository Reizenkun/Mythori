import { and, eq, isNull, ne, type SQL } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import type { JobStatus, NewJob, QueueStore } from '../types/queue.ts';

// A superseded job was split into others: it no longer stands for its key.
const SUPERSEDED: JobStatus = 'superseded';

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

/** The job that stands for the key: the unique index of the standing jobs lets one at most. */
async function standingId(querier: Querier, job: NewJob): Promise<number | undefined> {
  const [standing] = await querier.select({ id: jobs.id }).from(jobs).where(standingJobsOf(job));
  return standing?.id;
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
  // The unique index of the standing jobs refused the row: another job of the key came in
  // between the look and the insert, whatever has become of it since.
  const winner = await standingId(querier, job);
  if (winner === undefined) {
    throw new Error(`a job of ${keyText(job)} was refused as a second one, yet none is there`);
  }
  return winner;
}

export async function enqueue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  const standing = await standingId(store.db, job);
  if (standing !== undefined) {
    return standing;
  }
  return insertOrFind(store.db, job, createdAt);
}

export function requeue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  return store.db.transaction(async (transaction) => {
    // Locked, so that the status acted on below is the one this transaction read.
    const [standing] = await transaction
      .select({ id: jobs.id, status: jobs.status })
      .from(jobs)
      .where(standingJobsOf(job))
      .for('update');
    if (standing === undefined) {
      return insertOrFind(transaction, job, createdAt);
    }
    // A running job is at work: queued again from its start, it would be taken from its attempt.
    const isRunning = standing.status === 'running';
    if (isRunning) {
      return standing.id;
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
      .where(eq(jobs.id, standing.id));
    return standing.id;
  });
}
