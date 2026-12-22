/** A failure the shell names: a code to tell it apart by, and a detail for a person to read. */
export interface ShellFailure {
  code: string;
  detail: string;
}

/** The shell's answer to one call. needs_program: the page runs without the desktop program. */
export type ShellAnswer<T> =
  | { status: 'done'; value: T }
  | { status: 'needs_program' }
  | { status: 'failed'; failure: ShellFailure };

/** Where the backend listens on this machine, and the launch token it asks for. */
export interface BackendAddress {
  port: number;
  token: string;
}

/** What the backend is doing, as the shell that runs it sees it. */
export type BackendPhase = 'starting' | 'running' | 'stopping' | 'stopped';

/** The backend's state in the shell. The revision grows with every change of the phase or the failure. */
export interface BackendState {
  revision: number;
  phase: BackendPhase;
  failure: ShellFailure | null;
}

/** What the page knows of the backend. Unknown: the shell did not answer, or answered something else. */
export type BackendWatch =
  | { status: 'known'; state: BackendState }
  | { status: 'unknown'; failure: ShellFailure }
  | { status: 'needs_program' };

/**
 * How many times the backend has run again after a stop, and what tells the next one.
 * `lastRunning` is the revision of the running state last seen, and `lastStarting` that of the
 * starting state last seen, null once that launch runs. `hasStopped`: the launch last seen is over,
 * or another one has begun.
 */
export interface RestartTrack {
  restarts: number;
  lastRunning: number | null;
  lastStarting: number | null;
  hasStopped: boolean;
}
