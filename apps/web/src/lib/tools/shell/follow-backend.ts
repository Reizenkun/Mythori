import type {
  BackendState,
  BackendWatch,
  RestartTrack,
  ShellAnswer,
  ShellFailure,
} from '../../types/shell.ts';
import { backendState } from './backend-state.ts';

/** The wait after an ask that failed. */
export const WATCH_RETRY_MS = 2_000;

/** The track before the first watch. */
export const NO_RESTARTS: RestartTrack = {
  restarts: 0,
  lastRunning: null,
  lastStarting: null,
  hasStopped: false,
};

/**
 * Follows the backend's state until stop(). Each ask names the revision of the last one, so the
 * shell holds it until the state changes; after a failed ask the next one starts anew. The handler
 * gets the first watch, and then each that differs from the one before it. Without the desktop
 * program it gets needs_program, and nothing more is asked. No handler is called after stop().
 * The handler must not throw: nothing here catches a throw, and after one at a known state no
 * further ask is made.
 */
export function followBackend(onWatch: (watch: BackendWatch) => void): { stop: () => void } {
  let isStopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let lastMark: string | null = null;

  async function ask(): Promise<void> {
    let after: number | null = null;
    while (!isStopped) {
      const answer: ShellAnswer<BackendState> = await backendState(after);
      if (isStopped) {
        return;
      }
      if (answer.status === 'needs_program') {
        report(answer);
        return;
      }
      if (answer.status === 'failed') {
        // Set before the handler, whose stop() clears it.
        retry = setTimeout(ask, WATCH_RETRY_MS);
        report({ status: 'unknown', failure: answer.failure });
        return;
      }
      after = answer.value.revision;
      report({ status: 'known', state: answer.value });
    }
  }

  function report(watch: BackendWatch): void {
    const mark = markOf(watch);
    if (mark !== lastMark) {
      lastMark = mark;
      onWatch(watch);
    }
  }

  ask();
  return {
    stop: () => {
      isStopped = true;
      clearTimeout(retry);
    },
  };
}

/**
 * Counts the times the backend runs again. A restart is a running state after a stop that was seen
 * under way or done, after a second start that was seen, or with another revision than the last
 * running state had; a first start is none. Not seen: a stop and a start that both passed between a
 * starting state and the running state after it, with no state read in between.
 */
export function trackRestarts(track: RestartTrack, watch: BackendWatch): RestartTrack {
  if (watch.status !== 'known') {
    return track;
  }
  const { phase, revision } = watch.state;
  if (phase === 'stopping' || phase === 'stopped') {
    return { ...track, hasStopped: true };
  }
  if (phase === 'starting') {
    // Only ever turned on here: the same start may be seen again after a failed ask.
    const isSecondStart = track.lastStarting !== null && track.lastStarting !== revision;
    return { ...track, hasStopped: track.hasStopped || isSecondStart, lastStarting: revision };
  }
  const isRestart =
    track.hasStopped || (track.lastRunning !== null && track.lastRunning !== revision);
  return {
    restarts: isRestart ? track.restarts + 1 : track.restarts,
    lastRunning: revision,
    lastStarting: null,
    hasStopped: false,
  };
}

// What tells one watch from another. The text is kept, not the watch: that one is the handler's.
function markOf(watch: BackendWatch): string {
  const state = watch.status === 'known' ? watch.state : null;
  const failure = failureOf(watch);
  return JSON.stringify([
    watch.status,
    state?.revision,
    state?.phase,
    failure?.code,
    failure?.detail,
  ]);
}

function failureOf(watch: BackendWatch): ShellFailure | null {
  if (watch.status === 'needs_program') {
    return null;
  }
  return watch.status === 'known' ? watch.state.failure : watch.failure;
}
