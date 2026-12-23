import { activeJobStatus } from '@mythori/shared/schemas/jobs.ts';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import type {
  JobCheckpoint,
  JobKey,
  JobOrigin,
  JobStatus,
  NewJob,
  Querier,
  QueueStore,
  RequeueEnd,
  StandingJob,
} from '../types/queue.ts';

// A superseded job was split into others: it no longer stands for its key.
const SUPERSEDED: JobStatus = 'superseded';

/**
 * The look for the job that stands for the key: any but a superseded one, a job with no project
 * on a key of its own. The unique index of the standing jobs lets one stand at most.
 */
export function standingJob(querier: Querier, key: JobKey) {
  const projectId = key.projectId ?? null;
  const sameProject = projectId === null ? isNull(jobs.projectId) : eq(jobs.projectId, projectId);
  return querier
    .select({
      id: jobs.id,
      status: jobs.status,
      errorClass: jobs.errorClass,
      closedReason: jobs.closedReason,
      checkpoint: jobs.checkpoint,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, key.workspaceId),
        sameProject,
        eq(jobs.kind, key.kind),
        eq(jobs.scope, key.scope),
        ne(jobs.status, SUPERSEDED),
      ),
    );
}

/** The job that stands for the key, for a reader; null when none does. */
export async function readStanding(store: QueueStore, key: JobKey): Promise<StandingJob | null> {
  const [standing] = await standingJob(store.db, key);
  if (standing === undefined) {
    return null;
  }
  // The queue writes only a JobCheckpoint, or nothing, into the column.
  return { ...standing, checkpoint: standing.checkpoint as JobCheckpoint | null };
}

function keyText(job: NewJob): string {
  const project = job.projectId ?? 'none';
  return `workspace ${job.workspaceId}, project ${project}, kind ${job.kind}, scope ${job.scope}`;
}

/** The error when the unique index refused the job as a second one of its key, yet none stands. */
function refusedYetNoneStands(job: NewJob): Error {
  return new Error(`a job of ${keyText(job)} was refused as a second one, yet none is there`);
}

/**
 * Inserts the job as queued, from the origin given: its id, or undefined when the unique index of
 * the standing jobs refused the row.
 */
async function insertQueued(
  querier: Querier,
  job: NewJob,
  createdAt: Date,
  origin?: JobOrigin,
): Promise<number | undefined> {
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
      parentId: origin?.parentId ?? null,
      runId: origin?.runId ?? null,
      createdAt,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  return inserted?.id;
}

/**
 * For enqueue: the inserted id; when the row was refused, the id of the job that stands; throws
 * when none does.
 */
async function insertOrFind(querier: Querier, job: NewJob, createdAt: Date): Promise<number> {
  const inserted = await insertQueued(querier, job, createdAt);
  if (inserted !== undefined) {
    return inserted;
  }
  // The unique index of the standing jobs refused the row: another job of the key came in
  // between the look and the insert, whatever has become of it since.
  const [winner] = await standingJob(querier, job);
  if (winner === undefined) {
    throw refusedYetNoneStands(job);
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

/** Queues the job again from its start, with the basis given. Its row is locked by the caller. */
async function restart(transaction: Transaction, id: number, job: NewJob): Promise<void> {
  await transaction
    .update(jobs)
    .set({
      status: 'queued',
      attempts: 0,
      workerDeaths: 0,
      errorClass: null,
      finishedAt: null,
      basis: job.basis ?? null,
      checkpoint: null,
      runAgain: false,
      runAgainBasis: null,
      closedReason: null,
    })
    .where(eq(jobs.id, id));
}

/**
 * What a requeue does to the key's standing job, its row locked: a running one is marked, any
 * other is queued again from its start. Undefined when none stands.
 */
async function requeueStanding(transaction: Transaction, job: NewJob): Promise<number | undefined> {
  // Locked, so that the status acted on below is the one this transaction read.
  const [standing] = await standingJob(transaction, job).for('update');
  if (standing === undefined) {
    return undefined;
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
  await restart(transaction, standing.id, job);
  return standing.id;
}

/**
 * The body of requeue inside a transaction the caller owns: the same three looks. A job it
 * inserts comes from the origin given; a job that already stands keeps its own.
 */
export async function requeueIn(
  transaction: Transaction,
  job: NewJob,
  createdAt: Date,
  origin?: JobOrigin,
): Promise<number> {
  const standing = await requeueStanding(transaction, job);
  if (standing !== undefined) {
    return standing;
  }
  const inserted = await insertQueued(transaction, job, createdAt, origin);
  if (inserted !== undefined) {
    return inserted;
  }
  // The refused insert means another job of the key came in after the first look: the requeue
  // acts on that one, as if it had come after it.
  const latecomer = await requeueStanding(transaction, job);
  if (latecomer === undefined) {
    throw refusedYetNoneStands(job);
  }
  return latecomer;
}

export function requeue(store: QueueStore, job: NewJob): Promise<number> {
  const createdAt = new Date(store.now());
  return store.db.transaction((transaction) => requeueIn(transaction, job, createdAt));
}

/**
 * What requeueUnlessActive does to the key's standing job, its row locked: one that waits or runs
 * is left as it is, any other is queued again from its start. Undefined when none stands.
 */
async function requeueInactive(
  transaction: Transaction,
  job: NewJob,
): Promise<RequeueEnd | undefined> {
  // Locked, so that two asks at once cannot both find the job inactive.
  const [standing] = await standingJob(transaction, job).for('update');
  if (standing === undefined) {
    return undefined;
  }
  const { id, status } = standing;
  if (activeJobStatus.safeParse(status).success) {
    return { kind: 'active', id };
  }
  await restart(transaction, id, job);
  return { kind: 'queued', id };
}

/** Like requeue, but a job of the key that waits or runs is left as it is and told as active. */
export function requeueUnlessActive(store: QueueStore, job: NewJob): Promise<RequeueEnd> {
  // Copied before any wait: a caller that changes its job meanwhile changes nothing here.
  const asked = structuredClone(job);
  const createdAt = new Date(store.now());
  return store.db.transaction(async (transaction) => {
    const standing = await requeueInactive(transaction, asked);
    if (standing !== undefined) {
      return standing;
    }
    const inserted = await insertQueued(transaction, asked, createdAt);
    if (inserted !== undefined) {
      return { kind: 'queued', id: inserted };
    }
    // The refused insert means another job of the key came in after the first look: the answer
    // goes by what stands there now.
    const latecomer = await requeueInactive(transaction, asked);
    if (latecomer === undefined) {
      throw refusedYetNoneStands(asked);
    }
    return latecomer;
  });
}
