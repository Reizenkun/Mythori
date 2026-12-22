import { randomUUID } from 'node:crypto';
import { activeJobStatus } from '@mythori/shared/schemas/jobs.ts';
import { and, asc, eq, gte, inArray, lt, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobAttempts, jobs, runs } from '../../database/index.ts';
import type { Claimed, JobFilter, Querier, QueueStore, Taker } from '../types/queue.ts';
import { limitLockWait, startedOverWhenAsked } from './ownership.ts';

/**
 * The jobs the filter names: by workspace and project when given, by kinds when it lists any,
 * without the ids it leaves out, and by the deaths of their worker in a row when given.
 */
export function matching(filter: JobFilter): SQL | undefined {
  const conditions: SQL[] = [];
  if (filter.workspaceId !== undefined) {
    conditions.push(eq(jobs.workspaceId, filter.workspaceId));
  }
  if (filter.projectId !== undefined) {
    conditions.push(eq(jobs.projectId, filter.projectId));
  }
  const kinds = filter.kinds ?? [];
  if (kinds.length > 0) {
    conditions.push(inArray(jobs.kind, kinds));
  }
  const exceptIds = filter.exceptIds ?? [];
  if (exceptIds.length > 0) {
    // A copy: drizzle types the list of notInArray, unlike that of inArray, as one it may change.
    conditions.push(notInArray(jobs.id, [...exceptIds]));
  }
  if (filter.minWorkerDeaths !== undefined) {
    conditions.push(gte(jobs.workerDeaths, filter.minWorkerDeaths));
  }
  if (filter.belowWorkerDeaths !== undefined) {
    conditions.push(lt(jobs.workerDeaths, filter.belowWorkerDeaths));
  }
  return and(...conditions);
}

/**
 * A job waiting, or running with a lease that has run out: its worker died. The status is first
 * limited to the active ones, the list the claim index's predicate is built from, so that the
 * condition implies the predicate and the index can serve it.
 */
export function claimable(now: Date): SQL | undefined {
  return and(
    inArray(jobs.status, activeJobStatus.options),
    or(eq(jobs.status, 'queued'), lt(jobs.leaseUntil, now)),
  );
}

/**
 * The pick of the next job a claim of the filter takes, by priority and then by age, with its row
 * locked.
 */
export function nextJob(querier: Querier, now: Date, filter: JobFilter) {
  // The row lock keeps two claimers off one job: without it eight claimers made 3,698 claims of
  // 1,000 jobs in one run. Skipping a locked row lets a claimer take the next job instead of
  // waiting.
  return querier
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(claimable(now), matching(filter)))
    .orderBy(asc(jobs.priority), asc(jobs.id))
    .limit(1)
    .for('update', { skipLocked: true });
}

/**
 * Whether the run takes jobs: false when it is there and not running. Its row stays locked against
 * its end until the transaction ends. A run that is not there is left to the foreign key.
 */
async function takesJobs(transaction: Transaction, runId: number): Promise<boolean> {
  // The lock the foreign key takes anyway. An end's lock waits for it, so no job is given to a run
  // whose report is being written; a pause's or a stop's does not, and such a job hands itself back.
  const [run] = await transaction
    .select({ state: runs.state })
    .from(runs)
    .where(eq(runs.id, runId))
    .for('key share');
  return run === undefined || run.state === 'running';
}

/**
 * Takes the next job the filter names, by priority and then by age, for a new attempt of the
 * taker's worker; with a run given, for that run. Null when there is none. A run that is not
 * running takes nothing: null. A dead worker's job that was asked to run again starts over.
 */
export function claim(
  store: QueueStore,
  taker: Taker,
  filter: JobFilter,
  leaseMs: number,
): Promise<Claimed | null> {
  // Copied before any wait: a caller that changes its taker meanwhile would otherwise have the job
  // taken for one run and its attempt recorded for another worker, and one that changes its
  // filter, a job it did not name at the call.
  const { worker, runId } = taker;
  const { workspaceId, projectId, minWorkerDeaths, belowWorkerDeaths } = filter;
  const named: JobFilter = {
    workspaceId,
    projectId,
    kinds: [...(filter.kinds ?? [])],
    exceptIds: [...(filter.exceptIds ?? [])],
    minWorkerDeaths,
    belowWorkerDeaths,
  };
  const attemptId = randomUUID();
  return store.db.transaction(async (transaction) => {
    if (runId !== undefined) {
      await limitLockWait(transaction);
      if (!(await takesJobs(transaction, runId))) {
        return null;
      }
    }
    // Read once the transaction has its connection, and the run's row when a run is given: a claim
    // that waited for either longer than the lease would write a lease already run out, and
    // another worker could take the job at once.
    const now = new Date(store.now());
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const next = nextJob(transaction, now, named);
    // A run left out is not written (drizzle drops an undefined value): the job keeps its run. A
    // job taken from a dead worker that was asked to run again starts over from the basis that
    // request gave, as runAgain starts it; a queued job never carries the mark.
    const [job] = await transaction
      .update(jobs)
      .set({
        status: 'running',
        attemptId,
        leaseUntil,
        attempts: sql`case when ${jobs.runAgain} then 1 else ${jobs.attempts} + 1 end`,
        ...startedOverWhenAsked(),
        runId,
      })
      .where(eq(jobs.id, sql`(${next})`))
      .returning();
    if (job === undefined) {
      return null;
    }
    // The attempt of a worker that died ends here: it would read running for ever.
    await transaction
      .update(jobAttempts)
      .set({ status: 'discarded', endedAt: now })
      .where(and(eq(jobAttempts.jobId, job.id), eq(jobAttempts.status, 'running')));
    await transaction
      .insert(jobAttempts)
      .values({ attemptId, jobId: job.id, worker, status: 'running', startedAt: now });
    return { job, attemptId };
  });
}

/** Moves the lease on, never back; false when the attempt no longer owns the job. */
export function heartbeat(store: QueueStore, claimed: Claimed, leaseMs: number): Promise<boolean> {
  // A transaction for the clock's sake, as in the claim: read once the beat has its connection,
  // so that a beat that waited for one longer than the lease does not write a lease already run
  // out, while the job could be taken from the worker still at work on it.
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    const leaseUntil = new Date(store.now() + leaseMs);
    // Two beats of one attempt can overlap, and the one with the later lease can be written
    // first: the other, which waited for the row, keeps the later lease rather than writing
    // its own.
    const beaten = await transaction
      .update(jobs)
      .set({ leaseUntil: sql`greatest(${jobs.leaseUntil}, ${leaseUntil})` })
      .where(
        and(
          eq(jobs.id, claimed.job.id),
          eq(jobs.attemptId, claimed.attemptId),
          eq(jobs.status, 'running'),
        ),
      )
      .returning({ id: jobs.id });
    return beaten.length === 1;
  });
}
