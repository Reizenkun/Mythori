import { eq } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { StaleBasisError } from '../tools/stale-basis.ts';
import type {
  AttemptEnd,
  AttemptUsage,
  CheckpointWrite,
  Claimed,
  FailEnd,
  FailOptions,
  JobCheckpoint,
  JobWrite,
  QueueStore,
} from '../types/queue.ts';
import { costAdded, endAttempt, lockJob, owns, recordLost, runAgain } from './ownership.ts';

/**
 * Makes the caller's write in a savepoint: null when it is made, the reason when it threw
 * StaleBasisError, and then nothing it wrote stays. Any other error is thrown as it came.
 */
async function writeUnlessStale(transaction: Transaction, write: JobWrite): Promise<string | null> {
  try {
    await transaction.transaction((savepoint) => write(savepoint));
    return null;
  } catch (error) {
    if (error instanceof StaleBasisError) {
      return error.message;
    }
    throw error;
  }
}

/**
 * Ends the job as done, with the caller's write in the same transaction, while the attempt owns
 * it; a job asked to run again while it ran is queued again. 'lost' when the attempt no longer
 * owns the job: the write is not made, and only what the attempt spent is kept. 'stale' when the
 * write threw StaleBasisError: nothing the write wrote stays, the job is closed as superseded
 * with the error's reason, and what the attempt spent is kept.
 */
export function complete(
  store: QueueStore,
  claimed: Claimed,
  write: JobWrite,
  usage?: AttemptUsage,
): Promise<'done' | 'lost' | 'stale'> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked: the times written are those of the change, however long the
    // wait for the row.
    const now = new Date(store.now());
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, { at: now, usage });
      return 'lost';
    }
    const staleReason = await writeUnlessStale(transaction, write);
    const isStale = staleReason !== null;
    await transaction
      .update(jobs)
      .set({
        status: isStale ? 'superseded' : 'done',
        closedReason: staleReason,
        errorClass: null,
        leaseUntil: null,
        finishedAt: now,
        costUsd: costAdded(usage),
      })
      .where(eq(jobs.id, row.id));
    // The attempt reported in order while it owned the job, whatever its write found.
    await endAttempt(transaction, claimed, 'ok', { at: now, usage });
    await runAgain(transaction, row);
    return isStale ? 'stale' : 'done';
  });
}

/**
 * Records where the job stands, with the caller's write in the same transaction, while the
 * attempt owns it; the lease is left as it is. The place the write returns is stored; `where` is
 * stored when it returns none. False when the attempt no longer owns the job: the write is not
 * made.
 */
export function checkpoint(
  store: QueueStore,
  claimed: Claimed,
  where: JobCheckpoint,
  write: CheckpointWrite,
): Promise<boolean> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    if (!owns(row, claimed)) {
      return false;
    }
    const place = await write(transaction);
    await transaction
      .update(jobs)
      .set({ checkpoint: place ?? where })
      .where(eq(jobs.id, row.id));
    return true;
  });
}

/**
 * Puts the job back to wait for the next claim, with its basis and where it stands, while the
 * attempt owns it; a job asked to run again while it ran starts over instead. False when the
 * attempt no longer owns the job: only what the attempt spent is kept.
 */
export function handBack(
  store: QueueStore,
  claimed: Claimed,
  usage?: AttemptUsage,
): Promise<boolean> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked, as in complete.
    const now = new Date(store.now());
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, { at: now, usage });
      return false;
    }
    // A hand-back is not counted as an attempt: the count starts again.
    await transaction
      .update(jobs)
      .set({
        status: 'queued',
        attempts: 0,
        costUsd: costAdded(usage),
        errorClass: null,
        attemptId: null,
        leaseUntil: null,
      })
      .where(eq(jobs.id, row.id));
    await endAttempt(transaction, claimed, 'ok', { at: now, usage });
    await runAgain(transaction, row);
    return true;
  });
}

/**
 * The reason a job given up is written with, null when there is none. A reason holding a null
 * character is refused with a TypeError, before the write: the database would refuse it only as
 * an error of the query. A blank reason is refused the same way: the job would stand with a
 * reason that tells nothing.
 */
function givenUpReason(reason: string | undefined): string | null {
  if (reason?.includes('\u0000')) {
    throw new TypeError('the reason of a job given up holds a null character the database refuses');
  }
  const isBlank = reason?.trim() === '';
  if (isBlank) {
    throw new TypeError('the reason of a job given up is blank');
  }
  return reason ?? null;
}

/**
 * Ends the attempt with the error, while it owns the job: the job waits for another attempt when
 * the options allow a retry, and is closed as failed otherwise, with their give-up write in the
 * same transaction. A job asked to run again while it ran starts over instead, and the give-up
 * write is not made. 'failed' when the job stands as failed, 'queued' when it waits or starts
 * over. 'lost' when the attempt no longer owns the job: only what the attempt spent, and its
 * error, are kept.
 */
export function fail(
  store: QueueStore,
  claimed: Claimed,
  errorClass: string,
  options: FailOptions,
): Promise<FailEnd> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked, as in complete.
    const end: AttemptEnd = { at: new Date(store.now()), errorClass, usage: options.usage };
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, end);
      return 'lost';
    }
    // A job asked to run again goes on from its start: it is not given up.
    const isGivenUp = !options.retry && !row.runAgain;
    // The count of attempts goes on from here, and a failed job has no finish time. A job that is
    // not given up does not stand: it keeps no reason, and the reason is not read. Its worker
    // lived to record this failure, so a job that waits again starts its count of worker deaths
    // over, unless the failure is written in place of a hand-back, which keeps the count; a job
    // closed as failed keeps it, as it may be what closed the job.
    const isDeathCountReset = options.retry && options.keepsWorkerDeaths !== true;
    await transaction
      .update(jobs)
      .set({
        status: options.retry ? 'queued' : 'failed',
        errorClass,
        closedReason: isGivenUp ? givenUpReason(options.reason) : null,
        attemptId: null,
        leaseUntil: null,
        costUsd: costAdded(options.usage),
        ...(isDeathCountReset ? { workerDeaths: 0 } : {}),
      })
      .where(eq(jobs.id, row.id));
    await endAttempt(transaction, claimed, 'error', end);
    await runAgain(transaction, row);
    if (isGivenUp) {
      await options.onGiveUp?.(transaction);
    }
    return isGivenUp ? 'failed' : 'queued';
  });
}
