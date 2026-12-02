import { eq } from 'drizzle-orm';
import { jobs } from '../../database/index.ts';
import type {
  AttemptEnd,
  AttemptUsage,
  Claimed,
  FailOptions,
  JobCheckpoint,
  JobWrite,
  QueueStore,
} from '../types/queue.ts';
import { costAdded, endAttempt, lockJob, owns, recordLost, runAgain } from './ownership.ts';

/**
 * Ends the job as done, with the caller's write in the same transaction, while the attempt owns
 * it; a job asked to run again while it ran is queued again. 'lost' when the attempt no longer
 * owns the job: the write is not made, and only what the attempt spent is kept.
 */
export function complete(
  store: QueueStore,
  claimed: Claimed,
  write: JobWrite,
  usage?: AttemptUsage,
): Promise<'done' | 'lost'> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked: the times written are those of the change, however long the
    // wait for the row.
    const now = new Date(store.now());
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, { at: now, usage });
      return 'lost';
    }
    await write(transaction);
    await transaction
      .update(jobs)
      .set({
        status: 'done',
        errorClass: null,
        leaseUntil: null,
        finishedAt: now,
        costUsd: costAdded(usage),
      })
      .where(eq(jobs.id, row.id));
    await endAttempt(transaction, claimed, 'ok', { at: now, usage });
    await runAgain(transaction, row);
    return 'done';
  });
}

/**
 * Records where the job stands, with the caller's write in the same transaction, while the
 * attempt owns it; the lease is left as it is. False when the attempt no longer owns the job: the
 * write is not made.
 */
export function checkpoint(
  store: QueueStore,
  claimed: Claimed,
  where: JobCheckpoint,
  write: JobWrite,
): Promise<boolean> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    if (!owns(row, claimed)) {
      return false;
    }
    await write(transaction);
    await transaction.update(jobs).set({ checkpoint: where }).where(eq(jobs.id, row.id));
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
 * Ends the attempt with the error, while it owns the job: the job waits for another attempt when
 * the options allow a retry, and is closed as failed otherwise, with their give-up write in the
 * same transaction. A job asked to run again while it ran starts over instead, and the give-up
 * write is not made. False when the attempt no longer owns the job: only what the attempt spent,
 * and its error, are kept.
 */
export function fail(
  store: QueueStore,
  claimed: Claimed,
  errorClass: string,
  options: FailOptions,
): Promise<boolean> {
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked, as in complete.
    const end: AttemptEnd = { at: new Date(store.now()), errorClass, usage: options.usage };
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, end);
      return false;
    }
    // The count of attempts goes on from here, and a failed job has no finish time.
    await transaction
      .update(jobs)
      .set({
        status: options.retry ? 'queued' : 'failed',
        errorClass,
        attemptId: null,
        leaseUntil: null,
        costUsd: costAdded(options.usage),
      })
      .where(eq(jobs.id, row.id));
    await endAttempt(transaction, claimed, 'error', end);
    const isQueuedAgain = await runAgain(transaction, row);
    // A job asked to run again goes on from its start: it is not given up.
    const isGivenUp = !options.retry && !isQueuedAgain;
    if (isGivenUp) {
      await options.onGiveUp?.(transaction);
    }
    return true;
  });
}
