import { runSnapshot } from '@mythori/shared/contract/run-api.ts';
import type { RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';

const STARTED_AT = 1_796_185_571_949;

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

/** A snapshot of a workspace whose newest run is in this state; null: it never had a run. */
export function snapshotOf(state: RunState | null, lastEventId = 0): RunSnapshot {
  const run = {
    id: 1,
    state,
    startedAt: STARTED_AT,
    endedAt: state === 'ended' ? STARTED_AT + 2_000 : null,
    report: NO_JOBS,
  };
  return runSnapshot.parse({
    lastEventId,
    run: state === null ? null : run,
    jobsAtWork: [],
    holds: [],
  });
}
