import { and, asc, eq, inArray } from 'drizzle-orm';
import { jobAttempts, jobs } from '../../../database/index.ts';
import type { QueueStore } from '../../types/queue.ts';
import { limitLockWait, runAgain } from '../ownership.ts';

/**
 * Returns every job that is running when it reads them to the queue, and ends their running
 * attempts as discarded: the count. It does not tell whose attempt a job has, nor whether its lease
 * has run out. An attempt that still runs loses its job. Its later word changes neither the job's
 * status nor its result nor its checkpoint: it ends the attempt's record as discarded, with the
 * error class it names, and what the attempt spent is recorded there and added to the job's cost
 * once. Meant for the program that has just taken the lead, before its first claim. A job asked to
 * run again starts over from the basis that request gave; any other keeps what it had.
 */
export function returnAbandoned(store: QueueStore): Promise<number> {
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    const running = await transaction
      .select()
      .from(jobs)
      .where(eq(jobs.status, 'running'))
      .orderBy(asc(jobs.id))
      .for('update');
    if (running.length === 0) {
      return 0;
    }
    // Read once the rows are locked: a return that waited for them ends the attempts when it acts.
    const now = new Date(store.now());
    const runningIds = running.map((row) => row.id);
    await transaction
      .update(jobAttempts)
      .set({ status: 'discarded', endedAt: now })
      .where(and(inArray(jobAttempts.jobId, runningIds), eq(jobAttempts.status, 'running')));
    const keptIds = running.filter((row) => !row.runAgain).map((row) => row.id);
    if (keptIds.length > 0) {
      // The dead executor's attempt was counted at its claim and stays counted.
      await transaction
        .update(jobs)
        .set({ status: 'queued', attemptId: null, leaseUntil: null })
        .where(inArray(jobs.id, keptIds));
    }
    for (const row of running) {
      await runAgain(transaction, row);
    }
    return running.length;
  });
}
