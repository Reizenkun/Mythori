import { JOBS_AT_WORK_LIMIT } from '@mythori/shared/contract/run-api.ts';
import { runReport } from '@mythori/shared/schemas/runs.ts';
import type { RunReport, RunSnapshot } from '@mythori/shared/types/runs.ts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { jobs, runs } from '../../database/index.ts';
import type { Run } from '../types/runs.ts';
import { reportOf } from './report.ts';

/** The workspace's newest run and its jobs at work, every part as it stood at one moment. */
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
      return { run, jobsAtWork };
    },
    // One snapshot for the three reads: a change between two of them would tell of a run and of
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

/** The report written with the run's end: jobs added since are no part of it. */
function storedReportOf(run: Run): RunReport {
  const read = runReport.safeParse(run.report);
  if (!read.success) {
    throw new Error(`the stored report of run ${run.id} does not read`, { cause: read.error });
  }
  return read.data;
}
