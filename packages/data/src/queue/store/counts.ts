import { jobStatus } from '@mythori/shared/schemas/jobs.ts';
import { count } from 'drizzle-orm';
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
