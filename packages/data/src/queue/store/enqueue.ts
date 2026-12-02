import { and, eq, isNull, ne } from 'drizzle-orm';
import { jobs } from '../../database/index.ts';
import type { JobStatus, NewJob, Querier, QueueStore } from '../types/queue.ts';

// A superseded job was split into others: it no longer stands for its key.
const SUPERSEDED: JobStatus = 'superseded';

/**
 * The look for the job that stands for the key: any but a superseded one, a job with no project
 * on a key of its own. The unique index of the standing jobs lets one stand at most.
 */
export function standingJob(querier: Querier, job: NewJob) {
  const projectId = job.projectId ?? null;
  const sameProject = projectId === null ? isNull(jobs.projectId) : eq(jobs.projectId, projectId);
  return querier
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, job.workspaceId),
        sameProject,
        eq(jobs.kind, job.kind),
        eq(jobs.scope, job.scope),
        ne(jobs.status, SUPERSEDED),
      ),
    );
}

function keyText(job: NewJob): string {
  const project = job.projectId ?? 'none';
  return `workspace ${job.workspaceId}, project ${project}, kind ${job.kind}, scope ${job.scope}`;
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
  const [winner] = await standingJob(querier, job);
  if (winner === undefined) {
    throw new Error(`a job of ${keyText(job)} was refused as a second one, yet none is there`);
  }
  return winner.id;
}

export async function enqueue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  const [standing] = await standingJob(store.db, job);
  if (standing !== undefined) {
    return standing.id;
  }
  return insertOrFind(store.db, job, createdAt);
}

export function requeue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  return store.db.transaction(async (transaction) => {
    // Locked, so that the status acted on below is the one this transaction read.
    const [standing] = await standingJob(transaction, job).for('update');
    if (standing === undefined) {
      return insertOrFind(transaction, job, createdAt);
    }
    // A running job is at work, and queued again now it would be taken from its attempt: it is
    // marked instead, and the basis given is kept for the run that follows.
    const isRunning = standing.status === 'running';
    if (isRunning) {
      await transaction
        .update(jobs)
        .set({ runAgain: true, runAgainBasis: job.basis ?? null })
        .where(eq(jobs.id, standing.id));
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
        runAgain: false,
        runAgainBasis: null,
        closedReason: null,
      })
      .where(eq(jobs.id, standing.id));
    return standing.id;
  });
}
