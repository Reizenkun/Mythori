import { JOBS_AT_WORK_LIMIT } from '@mythori/shared/contract/run-api.ts';
import { runReport } from '@mythori/shared/schemas/runs.ts';
import type { RunReport, RunSnapshot } from '@mythori/shared/types/runs.ts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { jobs, roleHolds, runs } from '../../database/index.ts';
import type { Run } from '../types/runs.ts';
import { reportOf } from './report.ts';

/**
 * The workspace's newest run, its jobs at work and its model roles that wait, every part as it
 * stood at one moment.
 */
export function snapshotOf(
  db: Database,
  workspaceId: string,
): Promise<Omit<RunSnapshot, 'lastEventId'>> {
  return db.transaction(
    async (transaction) => {
      const [newest] = await transaction
        .select()
        .from(runs)
        .where(eq(runs.workspaceId, workspaceId))
        .orderBy(desc(runs.id))
        .limit(1);
      const run = newest === undefined ? null : await shownRun(transaction, newest);
      const jobsAtWork = await transaction
        .select({ id: jobs.id, kind: jobs.kind, scope: jobs.scope })
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.status, 'running')))
        .orderBy(asc(jobs.id))
        .limit(JOBS_AT_WORK_LIMIT);
      const holds = await shownHolds(transaction, workspaceId);
      return { run, jobsAtWork, holds };
    },
    // One snapshot for its reads: a change between two of them would tell of a run and of
    // jobs that never stood together.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

async function shownRun(transaction: Transaction, run: Run): Promise<RunSnapshot['run']> {
  return {
    id: run.id,
    state: run.state,
    startedAt: run.startedAt.getTime(),
    endedAt: run.endedAt?.getTime() ?? null,
    report: run.state === 'ended' ? storedReportOf(run) : await reportOf(transaction, run),
  };
}

/** The workspace's waiting roles, by the name of their field, their times in ms. */
async function shownHolds(
  transaction: Transaction,
  workspaceId: string,
): Promise<RunSnapshot['holds']> {
  const rows = await transaction
    .select({
      field: roleHolds.field,
      reason: roleHolds.reason,
      detail: roleHolds.detail,
      since: roleHolds.since,
      retryAt: roleHolds.retryAt,
    })
    .from(roleHolds)
    .where(eq(roleHolds.workspaceId, workspaceId))
    .orderBy(asc(roleHolds.field));
  return rows.map((row) => ({
    ...row,
    since: row.since.getTime(),
    retryAt: row.retryAt?.getTime() ?? null,
  }));
}

/** The report written with the run's end: jobs added since are no part of it. */
function storedReportOf(run: Run): RunReport {
  const read = runReport.safeParse(run.report);
  if (!read.success) {
    throw new Error(`the stored report of run ${run.id} does not read`, { cause: read.error });
  }
  return read.data;
}
