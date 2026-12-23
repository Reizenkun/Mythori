import type { RunAction, RunReport, RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';
import { t } from 'yapyak';
import { jobFailureText, joinedDetail } from '../../../lib/tools/failure-text/index.ts';

type Reason = RunReport['reasons'][number];
type Job = RunSnapshot['jobsAtWork'][number];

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

/** Why these jobs failed or were closed. A stale job is out of date, whatever class it carries. */
export function reasonText(reason: Reason): string {
  if (reason.of === 'stale') {
    return t('The job was out of date when it finished');
  }
  return jobFailureText(reason.errorClass);
}

/** The class and the text of a reason as the backend stored them; null when it has neither. */
export function reasonDetail({ errorClass, reason }: Reason): string | null {
  return joinedDetail(errorClass, reason);
}

/** Whether the details of a reason are its class alone: a code in English, with no stored words. */
export function isBareClass({ reason }: Reason): boolean {
  return reason === null || reason.trim() === '';
}

/** The kind and the scope of a job as the backend stored them; null when it has neither. */
export function jobDetail({ kind, scope }: Job): string | null {
  return joinedDetail(kind, scope);
}
