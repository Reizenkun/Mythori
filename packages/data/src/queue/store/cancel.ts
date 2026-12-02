import { activeJobStatus } from '@mythori/shared/schemas/jobs.ts';
import { and, eq, inArray } from 'drizzle-orm';
import { jobs } from '../../database/index.ts';
import type { QueueStore } from '../types/queue.ts';

/**
 * Cancels a queued or running job, and a request to run it again is dropped with it. A running
 * attempt loses the job at once: its heartbeat is false from then on. A closed job stays as it
 * is.
 */
export async function cancel(store: QueueStore, jobId: number): Promise<void> {
  await store.db
    .update(jobs)
    .set({
      status: 'cancelled',
      attemptId: null,
      leaseUntil: null,
      runAgain: false,
      runAgainBasis: null,
    })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, activeJobStatus.options)));
}
