import type { Classified, ErrorClass } from '../../model-layer/index.ts';
import type { HoldReason, RoleHold } from '../types/role-holds.ts';

/** The shortest time a hold stands. */
export const FIRST_PAUSE_MS = 10_000;
/**
 * The longest pause between two tries, whatever the service asked. A trial under way, or a clock
 * set back since the hold was written, keeps the role waiting longer.
 */
export const LONGEST_PAUSE_MS = 15 * 60_000;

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
