import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { StructuredCallResult, structuredCall } from '../../../../model-layer/index.ts';
import type { Claimed } from '../../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { placeHold } from '../../../store/role-holds.ts';
import { HOLD_EVENT_WAIT_MS, HOLD_TURN_WAIT_MS } from '../../../tools/hold-changes.ts';
import { TRIAL_MS } from '../../../tools/hold-rule.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, CallFault, RoleCall } from '../../../types/model-calls.ts';
import type { Role } from '../../../types/role-holds.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';
import { HELD_TEST_TIMEOUT_MS, heldChoices, heldHold, waitsOnLock } from '../../calls-database.ts';

// What a call does when its role's hold cannot be written, or the event of it cannot be stored.
// A stand-in answers in place of the call, so no request leaves.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
/** PostgreSQL's code for a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
const NOT_HELD = 'the hold of strong could not be written: ';
const NOT_RELEASED = 'the release of the hold of strong could not be written: ';
const NOT_GIVEN_BACK = 'the trial of strong could not be given back: ';

const SECOND_MS = 1_000;
/** How long a call under way may take to reach the stand-in, or its row and its hold the database. */
const STEP_SEEN = { timeout: 20_000 };
/** How long a write that waits for no turn would have, once its call's row is stored. */
const WRITE_CHANCE_MS = 500;
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;

const TRANSIENT = { kind: 'waits', reason: 'transient' };
const OK = { kind: 'ok' };
const REQUEST: RoleCall<typeof translationChunkOutput> = {
  field: 'strong',
  system: 'Translate each line.',
  user: '1. one',
  schema: translationChunkOutput,
};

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
let role: Role;

beforeAll(async () => {
  bench = await openCallsBench();
  role = { workspaceId: bench.workspaceId, field: 'strong' };
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
  await bench.choose('strong', await bench.aServiceAt(ADDRESS, KEY), 'model-a');
}, CLEARING_LIMIT_MS);

afterEach(() => {
  expect(bench.faults.splice(0)).toEqual([]);
});

/** A mock in place of structuredCall that answers as given. */
function standIn(answer: () => CallResult | Promise<CallResult>): typeof structuredCall {
  return vi.fn(async () => answer()) as unknown as typeof structuredCall;
}

/** A hold of the role written ten seconds before T by a call of long ago: due at T. */
async function dueHold(): Promise<void> {
  const why = { reason: 'transient', detail: null, leastPauseMs: 10 * SECOND_MS } as const;
  const now = new Date(T - 10 * SECOND_MS);
  expect(await placeHold(bench.db, { ...role, ...why, now })).not.toBeNull();
}

/**
 * Makes the point's call and locks the role's row after the call has taken its trial and before
 * it writes its hold. `ended` is how the call ends.
 */
async function rowHeldAfterTrial(point: AttemptCalls) {
  const reading = heldChoices(bench.db);
  try {
    await reading.locked;
    const ended = Promise.allSettled([point.call(REQUEST)]);
    // The model is read once the trial is taken.
    await waitsOnLock(bench.db, 'select ', STEP_SEEN.timeout);
    const held = heldHold(bench.db, role);
    await held.locked;
    return { held, ended };
  } finally {
    reading.release();
    await reading.done;
  }
}

describe('an event of a hold the store refuses', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each([
    { event: 'role.hold', isDue: false, answer: FAILED, result: TRANSIENT, isHeld: true },
    { event: 'role.released', isDue: true, answer: READ, result: OK, isHeld: false },
  ])(
    '$event: is told, and the write and the result stand',
    async ({ event, isDue, answer, result, isHeld }) => {
      if (isDue) {
        await dueHold();
      }
      const refusal = new Error('the table is full');
      bench.holdEvent().reject(refusal);
      const faults: CallFault[] = [];
      const calls = bench.calls(
        standIn(() => answer),
        (fault) => faults.push(fault),
      );
      expect(await calls.ofAttempt(claimed).call(REQUEST)).toMatchObject(result);
      const message = `the event ${event} of strong was not stored: the table is full`;
      expect(faults).toStrictEqual([{ message, cause: refusal }]);
      expect((await bench.holdOfField('strong')) !== null).toBe(isHeld);
      expect(bench.events).toEqual([]);
    },
  );
});

describe('a hold another transaction keeps locked', { timeout: HELD_TEST_TIMEOUT_MS }, () => {
  test.each([
    { name: 'failed', answer: FAILED, isStopped: false, result: TRANSIENT, words: NOT_HELD },
    { name: 'was answered', answer: READ, isStopped: false, result: OK, words: NOT_RELEASED },
    {
      name: 'its caller stopped',
      answer: FAILED,
      isStopped: true,
      result: { kind: 'aborted' },
      words: NOT_GIVEN_BACK,
    },
  ])('is told after a trial that $name, whose result stands', async (row) => {
    await dueHold();
    const stop = new AbortController();
    const answered = Promise.withResolvers<CallResult>();
    const call = standIn(() => answered.promise);
    const faults: CallFault[] = [];
    const calls = bench.calls(call, (fault) => faults.push(fault));
    const pending = calls.ofAttempt(claimed).call({ ...REQUEST, signal: stop.signal });
    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce(), STEP_SEEN);
    const held = heldHold(bench.db, role);
    try {
      await held.locked;
      if (row.isStopped) {
        stop.abort();
      }
      answered.resolve(row.answer);
      expect(await pending).toMatchObject(row.result);
      expect(faults).toHaveLength(1);
      expect(faults[0]?.message.startsWith(row.words)).toBe(true);
      expect(faults[0]?.cause).toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
      expect(bench.events).toEqual([]);
    } finally {
      held.release();
      await held.done;
    }
  });

  test('ends a call that could not take its trial, before any request', async () => {
    await dueHold();
    const call = standIn(() => READ);
    const held = heldHold(bench.db, role);
    try {
      await held.locked;
      const pending = bench.calls(call).ofAttempt(claimed).call(REQUEST);
      await expect(pending).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
      expect(call).not.toHaveBeenCalled();
      expect(bench.events).toEqual([]);
    } finally {
      held.release();
      await held.done;
    }
  });

  test('ends a call that found no model, whose trial is given back', {
    // Two locks are held, one after the other.
    timeout: 2 * HELD_TEST_TIMEOUT_MS,
  }, async () => {
    await dueHold();
    await bench.clearChoices();
    const call = standIn(() => READ);
    const point = bench.calls(call).ofAttempt(claimed);
    const { held, ended } = await rowHeldAfterTrial(point);
    try {
      bench.clock.now = T + SECOND_MS;
      // The hold's write has given up once the trial's return waits for the same row.
      const isReturning = waitsOnLock(bench.db, 'update "role_holds"', STEP_SEEN.timeout);
      await Promise.race([ended, isReturning]);
    } finally {
      held.release();
      await held.done;
    }
    const [end] = await ended;
    expect(end).toHaveProperty('reason.cause.code', LOCK_NOT_AVAILABLE);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      retryAt: new Date(T + SECOND_MS),
    });
    expect(bench.events).toEqual([]);
    await bench.choose('strong', await bench.aServiceAt(ADDRESS, KEY), 'model-a');
    expect(await point.call(REQUEST)).toMatchObject(OK);
    expect(call).toHaveBeenCalledOnce();
  });
});

test('a hold of a role with no model that cannot be written ends the call', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  // A workspace with no row has no model, and no hold can name it.
  const job = { ...claimed.job, workspaceId: randomUUIDv7() };
  const call = standIn(() => READ);
  const point = bench.calls(call).ofAttempt({ ...claimed, job });
  await expect(point.call(REQUEST)).rejects.toHaveProperty('cause.code', FOREIGN_KEY_VIOLATION);
  expect(call).not.toHaveBeenCalled();
  expect(bench.events).toEqual([]);
});

describe('behind the event of the hold, not stored yet', { timeout: TEST_TIMEOUT_MS }, () => {
  // The limits of a change would run through the steps of the second call, which last as long as
  // the machine makes them: past the event's limit the write behind it is right to go on. So these
  // two last longer than the test, and every other timer keeps its time.
  beforeEach(() => {
    const setTimer = globalThis.setTimeout;
    const stretched = (run: () => void, ms?: number, ...rest: []): NodeJS.Timeout => {
      const isLimit = ms === HOLD_EVENT_WAIT_MS || ms === HOLD_TURN_WAIT_MS;
      return setTimer(run, isLimit ? 2 * TEST_TIMEOUT_MS : ms, ...rest);
    };
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(stretched as typeof setTimeout);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    { step: 'a release', answer: READ, result: OK, event: 'role.released', after: null },
    {
      step: 'the next hold',
      answer: FAILED,
      result: TRANSIENT,
      event: 'role.hold',
      // The hold is fifteen seconds old when its turn comes, and lasts as long again.
      after: expect.objectContaining({ retryAt: new Date(T + 30 * SECOND_MS) }),
    },
  ])('$step waits, and reads the time at its turn', async ({ answer, result, event, after }) => {
    const insert = bench.holdEvent();
    const answers = [FAILED];
    const point = bench.calls(standIn(() => answers.shift() ?? answer)).ofAttempt(claimed);
    const first = point.call(REQUEST);
    try {
      await vi.waitFor(async () => {
        expect(await bench.holdOfField('strong')).not.toBeNull();
      }, STEP_SEEN);
      bench.clock.now = T + 10 * SECOND_MS;
      const second = point.call(REQUEST);
      // The hold's step is asked right after the second call's row.
      await vi.waitFor(async () => {
        expect(await bench.rowsOf(claimed.attemptId)).toHaveLength(2);
      }, STEP_SEEN);
      await delay(WRITE_CHANCE_MS);
      expect(await bench.holdOfField('strong')).toMatchObject({
        retryAt: new Date(T + 10 * SECOND_MS + TRIAL_MS),
      });
      expect(bench.events).toEqual([]);
      bench.clock.now = T + 15 * SECOND_MS;
      insert.resolve();
      expect(await Promise.all([first, second])).toMatchObject([TRANSIENT, result]);
    } finally {
      insert.resolve();
    }
    expect(await bench.holdOfField('strong')).toEqual(after);
    expect(bench.events).toMatchObject([{ type: 'role.hold' }, { type: event }]);
  });
});
