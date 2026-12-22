import type { DispatcherTiming } from '../../types/dispatcher.ts';
import { ABORT_LIMIT_MS } from './run-job.ts';

/** The timings of the loop when none is given. */
export const DEFAULT_TIMING: DispatcherTiming = {
  leaseMs: 120_000,
  lookAgainMs: 2_000,
  leadRetryMs: 2_000,
  abortLimitMs: ABORT_LIMIT_MS,
  limitsWaitMs: 10_000,
  callLimitMs: 60_000,
  drainLimitMs: 45_000,
};

// The longest wait a Node timer takes: a longer one fires at once.
const MAX_TIMER_MS = 2_147_483_647;

/**
 * A stop waits this much longer than the drain limit for the loop's end: the lead's release may
 * take LEAD_QUERY_LIMIT_MS. A stop that then gives the lead up itself waits this much more for
 * that release.
 */
export const STOP_MARGIN_MS = 10_000;

// The least each timing takes. A lease's heartbeat comes every third of it, which a lease under
// 3 ms makes shorter than a timer's millisecond; an abort limit of 0 gives a work up at once.
const LEAST: Readonly<Record<keyof DispatcherTiming, number>> = {
  leaseMs: 3,
  lookAgainMs: 1,
  leadRetryMs: 1,
  abortLimitMs: 0,
  limitsWaitMs: 1,
  callLimitMs: 1,
  drainLimitMs: 1,
};

/**
 * The timings given over the defaults; one left out or undefined is the default's. A TypeError
 * names a timing that is not a whole number from 1 to 2,147,483,647: from 3 for the lease, from 0
 * for the abort limit. It also names a drain limit that is not longer than the abort limit, under
 * which a stop would stop waiting before its jobs' works are given up, and a drain limit over
 * 2,147,473,647: a stop waits for it and STOP_MARGIN_MS more, and no timer waits longer than
 * 2,147,483,647 ms.
 */
export function timingOf(given: Partial<DispatcherTiming> = {}): DispatcherTiming {
  const timing = { ...DEFAULT_TIMING };
  for (const name of Object.keys(LEAST) as (keyof DispatcherTiming)[]) {
    const value = given[name];
    if (value === undefined) {
      continue;
    }
    if (!Number.isInteger(value) || value < LEAST[name] || value > MAX_TIMER_MS) {
      throw new TypeError(
        `the timing ${name} must be a whole number of milliseconds from ${LEAST[name]} to ` +
          `2,147,483,647, not ${String(value)}`,
      );
    }
    timing[name] = value;
  }
  if (timing.drainLimitMs <= timing.abortLimitMs) {
    throw new TypeError(
      `the timing drainLimitMs, ${timing.drainLimitMs}, must be longer than abortLimitMs, ` +
        `${timing.abortLimitMs}: a stop waits for its jobs past their abort limit`,
    );
  }
  if (timing.drainLimitMs + STOP_MARGIN_MS > MAX_TIMER_MS) {
    throw new TypeError(
      `the timing drainLimitMs, ${timing.drainLimitMs}, must be at most ` +
        `${MAX_TIMER_MS - STOP_MARGIN_MS}: a stop waits for it and ${STOP_MARGIN_MS} ms more, ` +
        `and no timer waits longer than ${MAX_TIMER_MS} ms`,
    );
  }
  return timing;
}

/**
 * A rest that a nudge ends early. A nudge ends every rest under way and clears its timer; a nudge
 * while nothing rests ends the next rest at once, and that one alone.
 */
export function createRest(): { rest(ms: number): Promise<void>; nudge(): void } {
  let isNudged = false;
  const resting = new Set<() => void>();
  return {
    rest: (ms) => {
      if (isNudged) {
        isNudged = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const end = (): void => {
          clearTimeout(timer);
          resting.delete(end);
          resolve();
        };
        const timer = setTimeout(end, ms);
        resting.add(end);
      });
    },
    nudge: () => {
      if (resting.size === 0) {
        isNudged = true;
        return;
      }
      for (const end of [...resting]) {
        end();
      }
    },
  };
}
