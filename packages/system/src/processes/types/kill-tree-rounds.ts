import type { ChildProcess } from 'node:child_process';

/**
 * A root of the fixture a test started: when it was started, when its exit was seen, and the
 * file and mark it was given.
 */
export interface StartedRoot {
  child: ChildProcess;
  startedAtMs: number;
  goneAtMs: number | null;
  file: string;
  mark: string;
}

/** What bounds a root of the fixture: the most children it starts, and how long it lives unless it is killed. */
export interface RoundLimits {
  mostChildren: number;
  lifeMs: number;
}
