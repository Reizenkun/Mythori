import { activeJobStatus } from '@mythori/shared/schemas/jobs.ts';
import { and, eq, inArray } from 'drizzle-orm';
import { jobAttempts, jobs } from '../../database/index.ts';
import type { QueueStore } from '../types/queue.ts';
import { limitLockWait } from './ownership.ts';

/**
 * Cancels a queued or running job, and a request to run it again is dropped with it. A running
 * attempt loses the job at once: its heartbeat is false from then on, and its record ends as
 * discarded at the cancel's time. A closed job stays as it is.
 */
export async function cancel(store: QueueStore, jobId: number): Promise<void> {
  await store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    const cancelled = await transaction
      .update(jobs)
      .set({
        status: 'cancelled',
        attemptId: null,
        leaseUntil: null,
        runAgain: false,
        runAgainBasis: null,
      })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, activeJobStatus.options)))
      .returning({ id: jobs.id });
    if (cancelled.length === 0) {
      return;
    }
    const endedAt = new Date(store.now());
    // Left as it was, the revoked attempt would read running for ever, and the record of attempts
    // could not tell it from a current one.
    await transaction
      .update(jobAttempts)
      .set({ status: 'discarded', endedAt })
      .where(and(eq(jobAttempts.jobId, jobId), eq(jobAttempts.status, 'running')));
  });
}
