import { sceneJob } from '@mythori/shared/contract/projects-api.ts';
import { runSnapshot } from '@mythori/shared/contract/run-api.ts';
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { RoleHoldView, RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';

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

/** The scene's job in this status, with no failure and nothing gone through. */
export function jobOf(status: SceneJob['status'], fields: Partial<SceneJob> = {}): SceneJob {
  return sceneJob.parse({
    id: 7,
    status,
    errorClass: null,
    reason: null,
    progress: null,
    ...fields,
  });
}

/** How far a job came: up to this position, with every line before it written. */
export function progressOf(
  next: number,
  counts: Partial<NonNullable<SceneJob['progress']>> = {},
): NonNullable<SceneJob['progress']> {
  const missed = { missed: 0, refused: 0, cutOff: 0, unreadable: 0, missedAt: [] };
  const left = { outdated: 0, sourceLeft: 0, requestMark: 0 };
  return { next, written: next, kept: 0, ...missed, ...left, reasoningLeftOut: 0, ...counts };
}

/** The work of a workspace whose newest run is in this state; null: it never had a run. */
export function workOf(state: RunState | null, holds: RoleHoldView[] = []): RunSnapshot {
  const endedAt = state === 'ended' ? STARTED_AT + 2_000 : null;
  const run = { id: 1, state, startedAt: STARTED_AT, endedAt, report: NO_JOBS };
  return runSnapshot.parse({
    lastEventId: 0,
    run: state === null ? null : run,
    jobsAtWork: [],
    holds,
  });
}
