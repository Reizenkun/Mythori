import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { randomMasterKey } from '../../../../keys/index.ts';
import { setChoice } from '../../../../model-choices/index.ts';
import type { StructuredCallResult, structuredCall } from '../../../../model-layer/index.ts';
import type { Claimed } from '../../../../queue/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { placeHold } from '../../../store/role-holds.ts';
import { TRIAL_MS } from '../../../tools/hold-rule.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../../types/model-calls.ts';
import type { Role } from '../../../types/role-holds.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';
import { heldChoice } from '../../calls-database.ts';

// What a call leaves behind when the user saves its field's settings while it is under way. A
// stand-in answers in place of the call, so no request leaves, and a test decides when it ends.

/** Runs once, after a field's model was read and before the call has it; null: nothing runs. */
const reading = vi.hoisted(() => ({ afterNext: null as (() => Promise<void>) | null }));

vi.mock('../../../../model-choices/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../model-choices/index.ts')>();
  return {
    ...actual,
    resolveModel: async (...args: Parameters<typeof actual.resolveModel>) => {
      const resolved = await actual.resolveModel(...args);
      const hook = reading.afterNext;
      reading.afterNext = null;
      await hook?.();
      return resolved;
    },
  };
});

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
const NOT_HELD = 'the hold of strong could not be written: ';

const SECOND_MS = 1_000;
/** How long a call under way may take to reach the stand-in. */
const STAND_IN_CALLED = { timeout: 20_000 };
const TEST_TIMEOUT_MS = 60_000;
/** How long a hold's write may take to come to a save under way: the stand-in is asked first. */
const WRITE_COMES_LIMIT_MS = 2 * STAND_IN_CALLED.timeout;

const TRANSIENT = { kind: 'waits', reason: 'transient' };
const REQUEST: RoleCall<typeof translationChunkOutput> = {
  field: 'strong',
  system: 'Translate each line.',
  user: '1. αβγ жзи 字',
  schema: translationChunkOutput,
};

type CallResult = StructuredCallResult<unknown>;

const READ: CallResult = {
  kind: 'ok',
  data: { items: [{ n: 1, text: '字 жзи αβγ' }] },
  usage: { ms: 1 },
};
const FAILED: CallResult = {
  kind: 'failed',
  classified: { errorClass: 'transient', detail: 'why it failed' },
  usage: { ms: 1 },
};
const REFUSED: CallResult = {
  kind: 'failed',
  classified: { errorClass: 'fatal_config', detail: 'why it was refused' },
  usage: { ms: 1 },
};

let bench: CallsBench;
let claimed: Claimed;
let role: Role;
let serviceId: string;

beforeAll(async () => {
  bench = await openCallsBench();
  role = { workspaceId: bench.workspaceId, field: 'strong' };
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  reading.afterNext = null;
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
  serviceId = await bench.aServiceAt(ADDRESS, KEY);
  await bench.choose('strong', serviceId, 'model-a');
}, TEST_ROWS_TIMEOUT_MS);

afterEach(() => {
  expect(bench.faults.splice(0)).toEqual([]);
});

/** The point of the test's attempt over a stand-in, and the answer each call of it waits for. */
function standIn(): { asked: PromiseWithResolvers<CallResult>[]; point: AttemptCalls } {
  const asked: PromiseWithResolvers<CallResult>[] = [];
  const call = (): Promise<CallResult> => {
    const answer = Promise.withResolvers<CallResult>();
    asked.push(answer);
    return answer.promise;
  };
  const stand = call as unknown as typeof structuredCall;
  return { asked, point: bench.calls(stand).ofAttempt(claimed) };
}

/** Answers the call that reached the stand-in as that one, counted from 0, once it is there. */
async function reached(
  asked: PromiseWithResolvers<CallResult>[],
  index: number,
): Promise<PromiseWithResolvers<CallResult>> {
  return await vi.waitFor(() => {
    const answer = asked[index];
    if (answer === undefined) {
      throw new Error(`${asked.length} calls reached the stand-in, and none is number ${index}`);
    }
    return answer;
  }, STAND_IN_CALLED);
}

/** Saves the field's choice, as the user does. */
async function save(modelId: string | null, ofService = serviceId): Promise<void> {
  const service = modelId === null ? null : ofService;
  const input = { serviceId: service, modelId, params: {} };
  const outcome = await setChoice(bench.db, role.workspaceId, role.field, input);
  expect(outcome).toMatchObject({ kind: 'set', choice: { modelId } });
}

/** A hold of the role written ten seconds before T by a call of long ago: due at T. */
async function dueHold(): Promise<void> {
  const why = { reason: 'transient', detail: null, leastPauseMs: 10 * SECOND_MS } as const;
  const now = new Date(T - 10 * SECOND_MS);
  const placed = await placeHold(bench.db, { ...role, ...why, now, generation: 0 });
  expect(placed).toMatchObject({ retryAt: new Date(T) });
}

describe('a call whose field is saved meanwhile', { timeout: TEST_TIMEOUT_MS }, () => {
  test('writes no hold when it fails, and the next call of its attempt has the new model', async () => {
    const { asked, point } = standIn();
    const pending = point.call(REQUEST);
    const first = await reached(asked, 0);
    await save('model-b');
    first.resolve(FAILED);
    expect(await pending).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toEqual([]);
    const next = point.call(REQUEST);
    (await reached(asked, 1)).resolve(READ);
    expect(await next).toMatchObject({ kind: 'ok' });
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { modelId: 'model-a', outcome: 'transient' },
      { modelId: 'model-b', outcome: 'ok' },
    ]);
  });

  test.each([
    { name: 'fails', answer: FAILED, result: TRANSIENT },
    { name: 'is answered', answer: READ, result: { kind: 'ok' } },
  ])('brings back no hold it had the trial of when it $name', async ({ answer, result }) => {
    await dueHold();
    const { asked, point } = standIn();
    const pending = point.call(REQUEST);
    const trying = await reached(asked, 0);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: new Date(T + TRIAL_MS) });
    await save('model-b');
    expect(await bench.holdOfField('strong')).toBeNull();
    trying.resolve(answer);
    expect(await pending).toMatchObject(result);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toEqual([]);
  });

  test('between the reading of its model and its request writes no hold either', async () => {
    reading.afterNext = () => save('model-b');
    const { asked, point } = standIn();
    const pending = point.call(REQUEST);
    (await reached(asked, 0)).resolve(FAILED);
    expect(await pending).toEqual(TRANSIENT);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([{ modelId: 'model-a' }]);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toEqual([]);
  });
});

describe('a call that has the trial of a hold', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each([
    {
      name: 'fails, writes a new hold and tells it once',
      answer: REFUSED,
      result: { kind: 'waits', reason: 'fatal_config' },
      left: expect.objectContaining({ reason: 'fatal_config', since: new Date(T) }),
      told: [{ type: 'role.hold', payload: { reason: 'fatal_config' } }],
    },
    {
      name: 'is answered, and tells nothing of a hold it did not remove',
      answer: READ,
      result: { kind: 'ok' },
      left: null,
      told: [],
    },
  ])('a passed check removed meanwhile $name', async ({ answer, result, left, told }) => {
    await dueHold();
    const { asked, point } = standIn();
    const pending = point.call(REQUEST);
    const trying = await reached(asked, 0);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: new Date(T + TRIAL_MS) });
    bench.events.splice(0);
    // A check that passed removes the row and leaves the choice and its count of saves.
    await bench.clearHolds();
    trying.resolve(answer);
    expect(await pending).toMatchObject(result);
    expect(await bench.holdOfField('strong')).toEqual(left);
    expect(bench.events).toMatchObject(told);
  });
});

describe('a call made after a save of its field', { timeout: TEST_TIMEOUT_MS }, () => {
  test('writes its hold when it fails', async () => {
    await save('model-b');
    const { asked, point } = standIn();
    const pending = point.call(REQUEST);
    (await reached(asked, 0)).resolve(FAILED);
    expect(await pending).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'transient' });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }]);
  });

  test.each([
    { name: 'no model', reason: 'no_model', saved: () => save(null) },
    {
      name: 'a key that cannot be read',
      reason: 'key_unreadable',
      saved: async () => {
        await save('model-b', await bench.aServiceAt(ADDRESS, KEY, randomMasterKey()));
      },
    },
  ])('writes the hold of $name', async ({ reason, saved }) => {
    await saved();
    const { asked, point } = standIn();
    expect(await point.call(REQUEST)).toEqual({ kind: 'waits', reason });
    expect(asked).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({ reason });
    expect(bench.events).toMatchObject([{ type: 'role.hold', payload: { reason } }]);
  });
});

test('a hold that waits for a save too long is told, and its trial is given back', {
  timeout: HELD_TEST_TIMEOUT_MS + STAND_IN_CALLED.timeout,
}, async () => {
  await dueHold();
  // Past the time the hold was due at, so that a trial given back shows a time of its own.
  bench.clock.now = T + SECOND_MS;
  const { asked, point } = standIn();
  const saving = heldChoice(bench.db, role, { waiterLimitMs: WRITE_COMES_LIMIT_MS });
  try {
    await saving.locked;
    const pending = point.call(REQUEST);
    (await reached(asked, 0)).resolve(FAILED);
    expect(await pending).toEqual(TRANSIENT);
    const told = bench.faults.splice(0);
    expect(told).toHaveLength(1);
    expect(told[0]?.message.startsWith(NOT_HELD)).toBe(true);
    expect(told[0]?.cause).toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      retryAt: new Date(T + SECOND_MS),
    });
    expect(bench.events).toEqual([]);
  } finally {
    saving.release();
    await saving.done;
  }
});
