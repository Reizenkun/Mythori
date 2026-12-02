import { eq } from 'drizzle-orm';
import { jobs } from '../../database/index.ts';
import type { AttemptUsage, Claimed, JobWrite, QueueStore } from '../types/queue.ts';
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
