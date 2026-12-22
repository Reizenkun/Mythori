import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ABORT_LIMIT_MS } from '../../../tools/dispatcher/run-job.ts';
import { createRest, DEFAULT_TIMING, timingOf } from '../../../tools/dispatcher/timing.ts';
import type { DispatcherTiming } from '../../../types/dispatcher.ts';

// The longest wait a Node timer takes.
const MAX_MS = 2_147_483_647;

// The longest drain limit: a stop waits for it and 10 s more, which no timer may pass.
const MAX_DRAIN_MS = 2_147_473_647;

const NAMES = [
  'leaseMs',
  'lookAgainMs',
  'leadRetryMs',
  'abortLimitMs',
  'limitsWaitMs',
  'callLimitMs',
  'drainLimitMs',
] as const satisfies readonly (keyof DispatcherTiming)[];

// Values no timing takes; the abort limit alone takes 0.
const REFUSED: readonly unknown[] = [
  0,
  -1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  MAX_MS + 1,
  '120',
];

const REFUSALS = NAMES.flatMap((name) =>
  REFUSED.filter((value) => !(name === 'abortLimitMs' && value === 0)).map(
    (value) => [name, value] as const,
  ),
);

/** The timings given, typed as timings whatever their values. */
function given(timings: Record<string, unknown>): Partial<DispatcherTiming> {
  return timings as Partial<DispatcherTiming>;
}

test('no timing given: the defaults', () => {
  expect(timingOf()).toEqual({
    leaseMs: 120_000,
    lookAgainMs: 2_000,
    leadRetryMs: 2_000,
    abortLimitMs: ABORT_LIMIT_MS,
    limitsWaitMs: 10_000,
    callLimitMs: 60_000,
    drainLimitMs: 45_000,
  });
  expect(DEFAULT_TIMING).toEqual(timingOf());
});

test('a timing given as undefined: its default', () => {
  expect(timingOf({ leaseMs: undefined, drainLimitMs: undefined })).toEqual(DEFAULT_TIMING);
});

test.each(REFUSALS)('%s given %o: a TypeError that names it', (name, value) => {
  const make = (): DispatcherTiming => timingOf(given({ [name]: value }));
  expect(make).toThrow(TypeError);
  expect(make).toThrow(name);
});

test('an abort limit of 0: taken', () => {
  expect(timingOf({ abortLimitMs: 0 })).toEqual({ ...DEFAULT_TIMING, abortLimitMs: 0 });
});

test.each<Partial<DispatcherTiming>>([
  { leaseMs: 3 },
  { leaseMs: MAX_MS },
  { lookAgainMs: 1 },
  { lookAgainMs: MAX_MS },
  { leadRetryMs: 1 },
  { leadRetryMs: MAX_MS },
  { abortLimitMs: 1 },
  // The abort limit is shorter than the drain limit, so its highest is one under the drain's.
  { abortLimitMs: MAX_DRAIN_MS - 1, drainLimitMs: MAX_DRAIN_MS },
  { limitsWaitMs: 1 },
  { limitsWaitMs: MAX_MS },
  { callLimitMs: 1 },
  { callLimitMs: MAX_MS },
  { drainLimitMs: 1, abortLimitMs: 0 },
  { drainLimitMs: MAX_DRAIN_MS },
])('%o: taken over the defaults', (timings) => {
  expect(timingOf(timings)).toEqual({ ...DEFAULT_TIMING, ...timings });
});

test.each([1, 2])('a lease of %i ms, whose heartbeat would be under 1 ms: refused', (leaseMs) => {
  const make = (): DispatcherTiming => timingOf({ leaseMs });
  expect(make).toThrow(TypeError);
  expect(make).toThrow('leaseMs');
  expect(timingOf({ leaseMs: 3 }).leaseMs).toBe(3);
});

test.each<[string, Partial<DispatcherTiming>]>([
  ['equal to the abort limit', { abortLimitMs: 5_000, drainLimitMs: 5_000 }],
  ['under the abort limit', { abortLimitMs: 5_000, drainLimitMs: 4_999 }],
  ['the default, under an abort limit given', { abortLimitMs: 45_000 }],
  ['any, under the longest abort limit', { abortLimitMs: MAX_MS, drainLimitMs: MAX_MS }],
  [
    'the longest a stop can wait for, under the longest abort limit',
    { abortLimitMs: MAX_MS, drainLimitMs: MAX_DRAIN_MS },
  ],
])('a drain limit %s: a TypeError that names both', (_case, timings) => {
  const make = (): DispatcherTiming => timingOf(timings);
  expect(make).toThrow(TypeError);
  expect(make).toThrow(/drainLimitMs.*abortLimitMs/);
});

test.each([MAX_DRAIN_MS + 1, MAX_MS])(
  'a drain limit of %i ms, which a stop cannot wait for: a TypeError that names it and its highest',
  (drainLimitMs) => {
    const make = (): DispatcherTiming => timingOf({ drainLimitMs });
    expect(make).toThrow(TypeError);
    expect(make).toThrow(/drainLimitMs.*2147473647/);
  },
);

/** Starts the rest; isOver tells whether it has ended, ends counts its ends. */
function resting(rest: Promise<void>): { isOver: () => boolean; ends: () => number } {
  let ends = 0;
  void rest.then(() => {
    ends += 1;
  });
  return { isOver: () => ends > 0, ends: () => ends };
}

/** Moves fake time on, then lets every step that waits for no timer be taken. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await turn();
}

// A rest's time passes on fake timers, only when the test moves it.
describe('a rest', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('ends by its time', async () => {
    const { rest } = createRest();
    const look = resting(rest(1_000));
    await advance(999);
    expect(look.isOver()).toBe(false);
    await advance(1);
    expect(look.isOver()).toBe(true);
  });

  test('ends by a nudge, and no timer is left', async () => {
    const { rest, nudge } = createRest();
    const look = resting(rest(1_000));
    await advance(10);
    expect(vi.getTimerCount()).toBe(1);
    nudge();
    await turn();
    expect(look.isOver()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a nudge before it ends the next rest at once, and that one alone', async () => {
    const { rest, nudge } = createRest();
    nudge();
    nudge();
    const first = resting(rest(1_000));
    await turn();
    expect(first.isOver()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const second = resting(rest(1_000));
    await advance(999);
    expect(second.isOver()).toBe(false);
    await advance(1);
    expect(second.isOver()).toBe(true);
  });

  test('ends only once: a nudge ends the rest under way, not the next one', async () => {
    const { rest, nudge } = createRest();
    const first = resting(rest(1_000));
    nudge();
    await advance(1_000);
    expect(first.ends()).toBe(1);
    const second = resting(rest(1_000));
    await advance(999);
    expect(second.isOver()).toBe(false);
    await advance(1);
    expect(second.ends()).toBe(1);
    expect(first.ends()).toBe(1);
  });

  test('two under way both end at one nudge', async () => {
    const { rest, nudge } = createRest();
    const first = resting(rest(1_000));
    const second = resting(rest(5_000));
    nudge();
    await turn();
    expect(first.isOver()).toBe(true);
    expect(second.isOver()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
