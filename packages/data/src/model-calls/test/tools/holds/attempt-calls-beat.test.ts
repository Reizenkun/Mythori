import { setTimeout as delay } from 'node:timers/promises';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { roleHolds } from '../../../../database/index.ts';
import { randomMasterKey } from '../../../../keys/index.ts';
import type { StructuredCallResult, structuredCall } from '../../../../model-layer/index.ts';
import type { Claimed } from '../../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { TRIAL_BEAT_MS, TRIAL_MS } from '../../../tools/hold-rule.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../../types/model-calls.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';

// A call keeps the trial it took for as long as it lives, and no longer. A stand-in answers in
// place of the call, so no request leaves, and a test decides when each call ends.
//
// Only the interval is faked, and no test here uses vi.waitFor: with faked timers it moves them on
// by its own interval at every look, and here that is the beat's clock.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

/** How long a call under way may take to reach the stand-in. */
const STAND_IN_CALLED_LIMIT_MS = 20_000;
/** How long a beat's statement may take to reach the database and end. */
const BEAT_WRITTEN_LIMIT_MS = 20_000;
/** How often a wait looks. */
const LOOK_EVERY_MS = 20;
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;

const TRANSIENT = { kind: 'waits', reason: 'transient' };

type CallResult = StructuredCallResult<unknown>;

const READ: CallResult = {
  kind: 'ok',
  data: { items: [{ n: 1, text: 'first' }] },
  usage: { ms: 1 },
};
const FAILED: CallResult = {
  kind: 'failed',
  classified: { errorClass: 'transient', detail: 'why it failed' },
  usage: { ms: 1 },
};

let bench: CallsBench;
let claimed: Claimed;

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
  await bench.choose('strong', await bench.aServiceAt(ADDRESS, KEY), 'model-a');
  await bench.db.insert(roleHolds).values({
    workspaceId: bench.workspaceId,
    field: 'strong',
    reason: 'transient',
    since: at(0),
    retryAt: at(0),
  });
}, CLEARING_LIMIT_MS);

afterEach(() => {
  const left = vi.getTimerCount();
  // Before any look at what is left: a failed test leaves no faked timer to the next one.
  vi.useRealTimers();
  const told = bench.faults.splice(0);
  expect(left).toBe(0);
  expect(told).toEqual([]);
});

function at(ms: number): Date {
  return new Date(T + ms);
}

function aRequest(signal?: AbortSignal): RoleCall<typeof translationChunkOutput> {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. one',
    schema: translationChunkOutput,
    signal,
  };
}

/** The point of the test's attempt over a stand-in whose calls wait for `answer`. */
function waitingStandIn(): {
  call: ReturnType<typeof vi.fn>;
  answer: PromiseWithResolvers<CallResult>;
  point: AttemptCalls;
} {
  const answer = Promise.withResolvers<CallResult>();
  const call = vi.fn(() => answer.promise);
  const point = bench.calls(call as unknown as typeof structuredCall).ofAttempt(claimed);
  return { call, answer, point };
}

/**
 * Looks every LOOK_EVERY_MS by the real clock until the look passes, for limitMs at most; then
 * throws the look's own failure.
 */
async function seen(look: () => void | Promise<void>, limitMs: number): Promise<void> {
  const endsAt = performance.now() + limitMs;
  for (;;) {
    try {
      await look();
      return;
    } catch (error) {
      if (performance.now() >= endsAt) {
        throw error;
      }
    }
    await delay(LOOK_EVERY_MS);
  }
}

/** Waits until the hold is due at that time. */
async function retryAtSeen(retryAt: Date): Promise<void> {
  await seen(async () => {
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt });
  }, BEAT_WRITTEN_LIMIT_MS);
}

describe('a trial of a call under way', { timeout: TEST_TIMEOUT_MS }, () => {
  test('outlasts the time it was taken for: no other call tries the role, and its answer releases it', async () => {
    const { call, answer, point } = waitingStandIn();
    const pending = point.call(aRequest());
    await seen(() => expect(call).toHaveBeenCalledOnce(), STAND_IN_CALLED_LIMIT_MS);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(TRIAL_MS) });
    bench.clock.now = T + TRIAL_BEAT_MS;
    vi.advanceTimersByTime(TRIAL_BEAT_MS);
    await retryAtSeen(at(TRIAL_BEAT_MS + TRIAL_MS));
    bench.clock.now = T + TRIAL_MS;
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    expect(call).toHaveBeenCalledOnce();
    answer.resolve(READ);
    expect(await pending).toMatchObject({ kind: 'ok' });
    expect(vi.getTimerCount()).toBe(0);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.released' }]);
  });

  test('moved on is the one its failure writes the hold over', async () => {
    const { call, answer, point } = waitingStandIn();
    const pending = point.call(aRequest());
    await seen(() => expect(call).toHaveBeenCalledOnce(), STAND_IN_CALLED_LIMIT_MS);
    bench.clock.now = T + TRIAL_BEAT_MS;
    vi.advanceTimersByTime(TRIAL_BEAT_MS);
    await retryAtSeen(at(TRIAL_BEAT_MS + TRIAL_MS));
    answer.resolve(FAILED);
    expect(await pending).toEqual(TRANSIENT);
    expect(vi.getTimerCount()).toBe(0);
    // The hold is as old as one beat, and lasts as long again.
    expect(await bench.holdOfField('strong')).toMatchObject({
      since: at(0),
      retryAt: at(2 * TRIAL_BEAT_MS),
    });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }]);
  });
});

describe('no beat is left', { timeout: TEST_TIMEOUT_MS }, () => {
  test('after a call its caller stopped', async () => {
    const { call, answer, point } = waitingStandIn();
    const stop = new AbortController();
    const pending = point.call(aRequest(stop.signal));
    await seen(() => expect(call).toHaveBeenCalledOnce(), STAND_IN_CALLED_LIMIT_MS);
    expect(vi.getTimerCount()).toBe(1);
    stop.abort();
    answer.resolve(FAILED);
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('after a call that threw', async () => {
    const { call, answer, point } = waitingStandIn();
    const pending = point.call(aRequest());
    await seen(() => expect(call).toHaveBeenCalledOnce(), STAND_IN_CALLED_LIMIT_MS);
    expect(vi.getTimerCount()).toBe(1);
    const error = new Error('the call broke');
    answer.reject(error);
    await expect(pending).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([
    { name: 'no model', reason: 'no_model', isChosen: false },
    { name: 'a key that cannot be read', reason: 'key_unreadable', isChosen: true },
  ])('after a call that found $name', async ({ reason, isChosen }) => {
    await bench.clearChoices();
    if (isChosen) {
      const sealed = await bench.aServiceAt(ADDRESS, KEY, randomMasterKey());
      await bench.choose('strong', sealed, 'model-a');
    }
    const { call, point } = waitingStandIn();
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason });
    expect(call).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
