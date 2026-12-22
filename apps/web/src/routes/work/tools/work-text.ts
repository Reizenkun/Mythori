import type { RunAction, RunState } from '@mythori/shared/types/runs.ts';
import { t } from 'yapyak';
import type { StreamBreak } from '../../../lib/types/events.ts';

/** Where the work stands; null when the workspace never had a run. */
export function runStateText(state: RunState | null): string {
  switch (state) {
    case null:
      return t('Work has not started');
    case 'running':
      return t('Work is running');
    case 'paused':
      return t('Work is paused');
    case 'stopping':
      return t('Work is stopping');
    case 'ended':
      return t('Work has ended');
    default:
      return state satisfies never;
  }
}

/**
 * The commands that make sense in a state of the run, in the order of their buttons. Unknown: the
 * snapshot never came; a start is safe whatever the run does.
 */
export function controlsOf(state: RunState | null | 'unknown'): RunAction[] {
  switch (state) {
    case null:
    case 'ended':
    case 'unknown':
      return ['start'];
    case 'running':
      return ['pause', 'stop'];
    case 'paused':
      return ['resume', 'stop'];
    case 'stopping':
      return [];
    default:
      return state satisfies never;
  }
}

/** Why the stream broke, for the technical details: codes and the program's own words, in English. */
export function breakDetail(reason: StreamBreak): string {
  switch (reason.kind) {
    case 'refused': {
      const status = `${reason.kind} ${reason.httpStatus}`;
      return reason.code === null ? status : `${status} ${reason.code}`;
    }
    case 'no_backend':
      return `${reason.kind} ${reason.failure.code}`;
    case 'handler':
      return `${reason.kind} ${reason.detail}`.trimEnd();
    default:
      return reason.kind;
  }
}
