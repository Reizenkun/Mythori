import type { Classified, ErrorClass } from '../../model-layer/index.ts';
import type { HoldReason, RoleHold } from '../types/role-holds.ts';

/** The classes of a failure in which the service answered. The others are the service's own failure. */
export const ANSWER_CLASSES: readonly ErrorClass[] = [
  'refusal',
  'truncated',
  'invalid_json',
  'schema_violation',
  'validation',
];

/** The classes of the service's own failure: each of them makes its role wait. */
export const SERVICE_CLASSES: readonly ErrorClass[] = [
  'fatal_config',
  'rate_limit',
  'transient',
  'timeout',
];

/** The shortest time a hold stands. */
export const FIRST_PAUSE_MS = 10_000;
/**
 * The longest pause between two tries, whatever the service asked. The role can wait longer: until
 * the end of a trial, also when the call that took it was killed or ended without its last write,
 * and after a clock set back since the hold was written.
 */
export const LONGEST_PAUSE_MS = 15 * 60_000;
/**
 * How long a trial stands unless the call that holds it moves its end on: after a killed program
 * the role waits no longer than this with nobody trying it.
 */
export const TRIAL_MS = 120_000;
/**
 * How often a call that holds a trial moves its end on. Three beats fit into a trial, so two may
 * fail when each ends within its beat: one that lasts longer takes the next one's place too.
 */
export const TRIAL_BEAT_MS = 30_000;

/**
 * Why the role waits after a call that failed so; null when the failure is of the answer and not
 * of the service: another call of the role may go through at once.
 */
export function holdReasonOf(errorClass: ErrorClass): HoldReason | null {
  switch (errorClass) {
    case 'fatal_config':
    case 'rate_limit':
    case 'transient':
    case 'timeout':
      return errorClass;
    case 'refusal':
    case 'truncated':
    case 'invalid_json':
    case 'schema_violation':
    case 'validation':
      return null;
    default:
      return errorClass satisfies never;
  }
}

/**
 * The shortest wait after the failure, in whole milliseconds: what the service asked, rounded up
 * so that the role is not tried before it, between the first and the longest pause.
 */
export function leastPauseMs(classified: Pick<Classified, 'retryAfterMs'> | null): number {
  const askedMs = classified?.retryAfterMs;
  if (askedMs === undefined || !Number.isFinite(askedMs)) {
    return FIRST_PAUSE_MS;
  }
  return Math.min(LONGEST_PAUSE_MS, Math.max(FIRST_PAUSE_MS, Math.ceil(askedMs)));
}

/** Whether the hold keeps its role from being called at that time. */
export function isStanding(hold: Pick<RoleHold, 'retryAt'> | null, now: Date): boolean {
  const retryAt = hold?.retryAt ?? null;
  return retryAt !== null && retryAt.getTime() > now.getTime();
}
