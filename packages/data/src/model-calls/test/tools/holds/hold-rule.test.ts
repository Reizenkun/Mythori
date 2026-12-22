import { describe, expect, test } from 'vitest';
import type { ErrorClass } from '../../../../model-layer/index.ts';
import {
  ANSWER_CLASSES,
  FIRST_PAUSE_MS,
  holdReasonOf,
  isStanding,
  LONGEST_PAUSE_MS,
  leastPauseMs,
  SERVICE_CLASSES,
} from '../../../tools/hold-rule.ts';
import type { HoldReason } from '../../../types/role-holds.ts';

// Every class a call can fail with: the type refuses a list that leaves one out.
const REASONS: Record<ErrorClass, HoldReason | null> = {
  fatal_config: 'fatal_config',
  rate_limit: 'rate_limit',
  transient: 'transient',
  timeout: 'timeout',
  refusal: null,
  truncated: null,
  invalid_json: null,
  schema_violation: null,
  validation: null,
};

test.each(Object.entries(REASONS))(
  'a call that failed with %s: the reason %s, and its class in one of the two lists',
  (word, reason) => {
    const errorClass = word as ErrorClass;
    expect(holdReasonOf(errorClass)).toBe(reason);
    expect(SERVICE_CLASSES.includes(errorClass)).toBe(reason !== null);
    expect(ANSWER_CLASSES.includes(errorClass)).toBe(reason === null);
  },
);

describe('the shortest wait', () => {
  test('of a failure with no classification is the first pause', () => {
    expect(leastPauseMs(null)).toBe(FIRST_PAUSE_MS);
  });

  test('of a service that named none is the first pause', () => {
    expect(leastPauseMs({})).toBe(FIRST_PAUSE_MS);
  });

  test.each([
    { asked: 60_000, waits: 60_000 },
    { asked: 3_600_000, waits: LONGEST_PAUSE_MS },
    { asked: 0, waits: FIRST_PAUSE_MS },
    { asked: -5, waits: FIRST_PAUSE_MS },
    { asked: Number.NaN, waits: FIRST_PAUSE_MS },
    { asked: Number.POSITIVE_INFINITY, waits: FIRST_PAUSE_MS },
    { asked: Number.NEGATIVE_INFINITY, waits: FIRST_PAUSE_MS },
    { asked: 12_345.6, waits: 12_346 },
    { asked: 9_999.2, waits: FIRST_PAUSE_MS },
    // Typed past the compiler.
    { asked: '60000' as unknown as number, waits: FIRST_PAUSE_MS },
  ])('of a service that asked for $asked ms is $waits ms', ({ asked, waits }) => {
    expect(leastPauseMs({ retryAfterMs: asked })).toBe(waits);
  });
});

describe('a hold', () => {
  const NOW = new Date('2026-12-01T10:00:00.123Z');

  function retryIn(ms: number): { retryAt: Date } {
    return { retryAt: new Date(NOW.getTime() + ms) };
  }

  test.each([
    { case: 'that is not there', hold: null, stands: false },
    { case: 'with no time to try again', hold: { retryAt: null }, stands: false },
    { case: 'whose time is a millisecond ahead', hold: retryIn(1), stands: true },
    { case: 'whose time is now', hold: retryIn(0), stands: false },
    { case: 'whose time was a millisecond ago', hold: retryIn(-1), stands: false },
  ])('$case: standing is $stands', ({ hold, stands }) => {
    expect(isStanding(hold, NOW)).toBe(stands);
  });
});
