import { activeJobStatus } from '@mythori/shared/schemas/jobs.ts';
import { RUN_REPORT_REASONS_LIMIT } from '@mythori/shared/schemas/runs.ts';
import type { RunReport } from '@mythori/shared/types/runs.ts';
import { inArray, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import type { JobStatus } from '../../queue/index.ts';
import { SPLIT_REASON } from '../../queue/index.ts';
import type { Run } from '../types/runs.ts';

/** One group of the run's jobs by how they stand, or the count of the workspace's active jobs. */
type ReportRow =
  | {
      isLeft: false;
      status: JobStatus;
      errorClass: string | null;
      closedReason: string | null;
      jobs: number;
    }
  | { isLeft: true; jobs: number };

type ReportReason = RunReport['reasons'][number];

/** Code-unit order, with no value last. */
function compareText(first: string | null, second: string | null): number {
  if (first === second) {
    return 0;
  }
  if (first === null) {
    return 1;
  }
  if (second === null) {
    return -1;
  }
  return first < second ? -1 : 1;
}

/** The most jobs first, then by error class, then by reason. */
function byWeight(first: ReportReason, second: ReportReason): number {
  return (
    second.count - first.count ||
    compareText(first.errorClass, second.errorClass) ||
    compareText(first.reason, second.reason)
  );
}

/** What the run did, counted from its jobs as they stand, with the active jobs of its workspace. */
export async function reportOf(transaction: Transaction, run: Run): Promise<RunReport> {
  // One statement, so that every count comes from one snapshot of the jobs.
  const result = await transaction.execute<ReportRow>(sql`
    select ${jobs.status} as "status", ${jobs.errorClass} as "errorClass",
           ${jobs.closedReason} as "closedReason", count(*)::int as "jobs", false as "isLeft"
      from ${jobs}
     where ${jobs.workspaceId} = ${run.workspaceId} and ${jobs.runId} = ${run.id}
     group by ${jobs.status}, ${jobs.errorClass}, ${jobs.closedReason}
    union all
    select null, null, null, count(*)::int, true
      from ${jobs}
     where ${jobs.workspaceId} = ${run.workspaceId}
       and ${inArray(jobs.status, activeJobStatus.options)}`);
  const report: RunReport = {
    jobs: 0,
    done: 0,
    failed: 0,
    stale: 0,
    split: 0,
    cancelled: 0,
    waiting: 0,
    running: 0,
    left: 0,
    unlisted: 0,
    reasons: [],
  };
  const reasons: ReportReason[] = [];
  for (const row of result.rows) {
    if (row.isLeft) {
      report.left = row.jobs;
      continue;
    }
    report.jobs += row.jobs;
    const reason = { errorClass: row.errorClass, reason: row.closedReason, count: row.jobs };
    switch (row.status) {
      case 'queued':
        report.waiting += row.jobs;
        break;
      case 'running':
        report.running += row.jobs;
        break;
      case 'done':
        report.done += row.jobs;
        break;
      case 'cancelled':
        report.cancelled += row.jobs;
        break;
      case 'failed':
        report.failed += row.jobs;
        reasons.push({ of: 'failed', ...reason });
        break;
      case 'superseded':
        // A job divided in two is split; any other job closed in favour of a newer basis is stale.
        if (row.closedReason === SPLIT_REASON) {
          report.split += row.jobs;
        } else {
          report.stale += row.jobs;
          reasons.push({ of: 'stale', ...reason });
        }
        break;
    }
  }
  report.reasons = reasons.sort(byWeight).slice(0, RUN_REPORT_REASONS_LIMIT);
  const listed = report.reasons.reduce((sum, group) => sum + group.count, 0);
  report.unlisted = report.failed + report.stale - listed;
  return report;
}
