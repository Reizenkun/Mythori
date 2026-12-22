import { runSnapshot } from '@mythori/shared/contract/run-api.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { RoleHoldView, RunReport, RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';

const STARTED_AT = 1_796_185_571_949;

/** Since when a hold waits that names no time: five past noon on 20 December, wherever a test runs. */
export const SINCE = new Date(2026, 11, 20, 12, 5).getTime();

const NO_JOBS = {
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

/**
 * A snapshot of a workspace whose newest run is in this state; null: it never had a run. A count
 * that is not given is zero, and so are the models that wait and the jobs at work.
 */
export function snapshotOf(
  state: RunState | null,
  lastEventId = 0,
  counts: Partial<RunReport> = {},
  more: { holds?: RoleHoldView[]; jobsAtWork?: RunSnapshot['jobsAtWork'] } = {},
): RunSnapshot {
  const run = {
    id: 1,
    state,
    startedAt: STARTED_AT,
    endedAt: state === 'ended' ? STARTED_AT + 2_000 : null,
    report: { ...NO_JOBS, ...counts },
  };
  return runSnapshot.parse({
    lastEventId,
    run: state === null ? null : run,
    jobsAtWork: more.jobsAtWork ?? [],
    holds: more.holds ?? [],
  });
}

/** A model of this field that waits for this reason. */
export function holdOf(
  field: ModelField,
  reason: string,
  more: Partial<RoleHoldView> = {},
): RoleHoldView {
  return { field, reason, detail: null, since: SINCE, retryAt: SINCE + 10_000, ...more };
}

/** The run of such a snapshot. */
export function runOf(
  state: RunState,
  counts: Partial<RunReport> = {},
): NonNullable<RunSnapshot['run']> {
  const { run } = snapshotOf(state, 0, counts);
  if (run === null) {
    throw new Error('A snapshot of a state holds its run.');
  }
  return run;
}
