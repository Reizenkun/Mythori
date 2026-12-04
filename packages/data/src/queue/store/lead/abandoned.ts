import { and, asc, eq, inArray } from 'drizzle-orm';
import { jobAttempts, jobs } from '../../../database/index.ts';
import type { QueueStore } from '../../types/queue.ts';
import { limitLockWait, runAgain } from '../ownership.ts';

/**
 * Returns every running job to the queue and ends its running attempts as discarded: the count.
 * For the program that has just taken the lead: no attempt of its own runs yet, so every running
 * job was left by an executor that died, whatever its lease says. A job asked to run again starts
 * over from the basis that request gave; any other keeps its attempts, basis, checkpoint, error
 * and cost.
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
