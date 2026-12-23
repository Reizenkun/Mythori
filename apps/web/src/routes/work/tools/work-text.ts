import type { RunAction, RunReport, RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';
import { t } from 'yapyak';
import { joinedDetail } from '../../../lib/tools/failure-text/index.ts';
import type { StreamBreak } from '../../../lib/types/events.ts';

type Reason = RunReport['reasons'][number];
type Job = RunSnapshot['jobsAtWork'][number];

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

/** Why these jobs failed or were closed. A stale job is out of date, whatever class it carries. */
export function reasonText(reason: Reason): string {
  if (reason.of === 'stale') {
    return t('The job was out of date when it finished');
  }
  switch (reason.errorClass) {
    case 'refusal':
      return t('The model refused to work with this text');
    case 'truncated':
      return t('The text or the answer was too long');
    case 'invalid_json':
    case 'schema_violation':
    case 'validation':
      return t('The model gave an answer that could not be read');
    case 'rate_limit':
      return t('The service asked to slow down');
    case 'transient':
      return t('The request to the service failed');
    case 'fatal_config':
      return t('The service did not accept the request');
    case 'timeout':
      return t('The service did not answer in time');
    case 'internal':
      return t('An error inside the program');
    case 'worker_died':
      return t('The job was interrupted several times');
    default:
      return t('Unknown reason');
  }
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
