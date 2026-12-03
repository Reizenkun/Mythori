import { activeJobStatus, jobStatus } from '@mythori/shared/schemas/jobs.ts';
import { and, count, inArray } from 'drizzle-orm';
import { jobs } from '../../database/index.ts';
import type { JobFilter, JobStatus, QueueStore } from '../types/queue.ts';
import { matching } from './claim.ts';

/** How many of the jobs the filter names stand at each status; a status with none counts 0. */
export async function counts(
  store: QueueStore,
  filter: JobFilter,
): Promise<Record<JobStatus, number>> {
  const rows = await store.db
    .select({ status: jobs.status, jobs: count() })
    .from(jobs)
    .where(matching(filter))
    .groupBy(jobs.status);
  // Built from the whole list of statuses, so every key of the record is there.
  const zeros = jobStatus.options.map((status): [JobStatus, number] => [status, 0]);
  const byStatus = Object.fromEntries(zeros) as Record<JobStatus, number>;
  for (const row of rows) {
    byStatus[row.status] = row.jobs;
  }
  return byStatus;
}

/** Whether any job the filter names waits or runs. */
export async function anyActive(store: QueueStore, filter: JobFilter): Promise<boolean> {
  // The statuses are the list the claim index's predicate is built from, so the index can serve
  // the look; one row found is the answer.
  const [active] = await store.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(inArray(jobs.status, activeJobStatus.options), matching(filter)))
    .limit(1);
  return active !== undefined;
}
