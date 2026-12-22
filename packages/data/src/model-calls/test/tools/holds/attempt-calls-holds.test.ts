import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { randomMasterKey } from '../../../../keys/index.ts';
import { resetGates } from '../../../../model-layer/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import type { ServiceStub, StubChatAnswer, StubRequest } from '../../../../test-service/index.ts';
import { startServiceStub } from '../../../../test-service/index.ts';
import { waitingRoles } from '../../../store/role-holds.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../../types/model-calls.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';

// The waits of a role whose service is asked over real HTTP: the stub answers as a test orders,
// the clock moves only when a test moves it, and the hold is read back from the database.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';

const SECOND_MS = 1_000;
// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const PATIENT_CALL_LIMIT_MS = 30 * SECOND_MS;
const SILENT_LIMIT_MS = 300;
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;

const GOOD_DATA = { items: [{ n: 1, text: 'first' }] };
const GOOD: StubChatAnswer = { kind: 'text', content: JSON.stringify(GOOD_DATA) };
const PROSE: StubChatAnswer = { kind: 'text', content: 'No JSON here, only words.' };
const WORDS = 'The workers are resting.';
const UNAVAILABLE: StubChatAnswer = { kind: 'error', status: 503, message: WORDS };
const SENTINEL = 'The service refuses this request:';

const TRANSIENT = { kind: 'waits', reason: 'transient' };

let bench: CallsBench;
let attemptId: string;
let point: AttemptCalls;
const started: ServiceStub[] = [];

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(resetGates);

beforeEach(async () => {
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  const claimed = await bench.claimNew();
  attemptId = claimed.attemptId;
  point = bench.calls().ofAttempt(claimed);
}, CLEARING_LIMIT_MS);

afterEach(async () => {
  await Promise.all(started.splice(0).map((stub) => stub.close()));
});

afterEach(() => {
  expect(bench.faults.splice(0)).toEqual([]);
});

/** A service that answers each chat request so, chosen for the field. */
async function serviceOf(
  chat: (request: StubRequest) => StubChatAnswer,
  field: ModelField = 'strong',
): Promise<ServiceStub> {
  const stub = await startServiceStub({ apiKey: KEY, models: [{ id: MODEL_ID }], chat });
  started.push(stub);
  await bench.choose(field, await bench.aServiceAt(stub.baseUrl, KEY), MODEL_ID);
  return stub;
}

/**
 * A service of the role `strong` whose first call, made at T, failed: the role waits. The next
 * call gets the answer given here.
 */
async function waitingService(next: StubChatAnswer): Promise<ServiceStub> {
  const answers = [UNAVAILABLE];
  const stub = await serviceOf(() => answers.shift() ?? next);
  expect(await point.call(aRequest())).toEqual(TRANSIENT);
  return stub;
}

function aRequest(
  fields: Partial<RoleCall<typeof translationChunkOutput>> = {},
): RoleCall<typeof translationChunkOutput> {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. one',
    schema: translationChunkOutput,
    timeoutMs: PATIENT_CALL_LIMIT_MS,
    ...fields,
  };
}

function at(ms: number): Date {
  return new Date(T + ms);
}

function waitingFields(): Promise<ModelField[]> {
  return waitingRoles(bench.db, bench.workspaceId, new Date(bench.clock.now));
}

describe('a role whose service failed', { timeout: TEST_TIMEOUT_MS }, () => {
  test("waits: the hold keeps the reason and the service's words, and the screen is told", async () => {
    await waitingService(GOOD);
    expect(await bench.holdOfField('strong')).toEqual({
      workspaceId: bench.workspaceId,
      field: 'strong',
      reason: 'transient',
      detail: expect.stringMatching(new RegExp(`^HTTP 503\\n.*${WORDS}`)),
      since: at(0),
      retryAt: at(10 * SECOND_MS),
    });
    expect(bench.events).toEqual([
      {
        workspaceId: bench.workspaceId,
        channel: 'work',
        type: 'role.hold',
        payload: { field: 'strong', reason: 'transient' },
      },
    ]);
    expect(await bench.rowsOf(attemptId)).toMatchObject([
      { outcome: 'transient', response: expect.stringContaining(WORDS) },
    ]);
    expect(await waitingFields()).toEqual(['strong']);
  });

  test('is not called again while its hold stands', async () => {
    const stub = await waitingService(GOOD);
    bench.clock.now = T + 5 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    expect(stub.requests).toHaveLength(1);
    expect(await bench.rowsOf(attemptId)).toHaveLength(1);
    expect(bench.events).toHaveLength(1);
  });

  test("is tried again at the hold's time, and an answer releases it", async () => {
    const stub = await waitingService(GOOD);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual({
      kind: 'ok',
      data: GOOD_DATA,
      isRepaired: false,
    });
    expect(stub.requests).toHaveLength(2);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([
      { type: 'role.hold' },
      { type: 'role.released', payload: { field: 'strong' } },
    ]);
    expect(await waitingFields()).toEqual([]);
  });

  test('waits on when the trial fails too, for as long as the trouble has lasted', async () => {
    await waitingService(UNAVAILABLE);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      since: at(0),
      retryAt: at(20 * SECOND_MS),
    });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }, { type: 'role.hold' }]);
  });

  test('is released by an answer that cannot be used: the service answers again', async () => {
    await waitingService(PROSE);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
    });
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.hold' }, { type: 'role.released' }]);
  });

  test('leaves the other roles to be called', async () => {
    await waitingService(GOOD);
    const junior = await serviceOf(() => GOOD, 'junior');
    expect(await point.call(aRequest({ field: 'junior' }))).toMatchObject({ kind: 'ok' });
    expect(junior.requests).toHaveLength(1);
    expect(await waitingFields()).toEqual(['strong']);
  });
});

describe('what makes a role wait', { timeout: TEST_TIMEOUT_MS }, () => {
  test('a key the service refuses', async () => {
    await serviceOf(() => ({ kind: 'error', status: 401, message: WORDS }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'fatal_config' });
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'fatal_config' });
  });

  test('a refusal that repeats the key, which stays out of the hold and the log', async () => {
    const stub = await serviceOf((request) => ({
      kind: 'error',
      status: 400,
      message: `${SENTINEL} ${request.authorization}`,
    }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'fatal_config' });
    expect(stub.requests.map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
    const hold = await bench.holdOfField('strong');
    const [row] = await bench.rowsOf(attemptId);
    expect(hold?.detail).toContain(SENTINEL);
    expect(row?.errorDetail).toContain(SENTINEL);
    expect(row?.response).toContain(SENTINEL);
    expect(holdsPieceOf(hold, KEY)).toBe(false);
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  // The call ends by its own limit whether or not the request has reached the stub, so nothing
  // here waits for the stub's record of it.
  test('a service that does not answer in time', async () => {
    await serviceOf(() => ({ kind: 'silent' }));
    const { signal } = new AbortController();
    const request = aRequest({ timeoutMs: SILENT_LIMIT_MS, signal });
    expect(await point.call(request)).toEqual({ kind: 'waits', reason: 'timeout' });
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'timeout' });
  });

  test('no model chosen', async () => {
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'no_model' });
    expect(await bench.rowsOf(attemptId)).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'no_model',
      detail: null,
      since: at(0),
      retryAt: at(10 * SECOND_MS),
    });
    expect(bench.events).toMatchObject([
      { type: 'role.hold', payload: { field: 'strong', reason: 'no_model' } },
    ]);
  });

  test('a key that cannot be read', async () => {
    const stub = await serviceOf(() => GOOD);
    const sealed = await bench.aServiceAt(stub.baseUrl, KEY, randomMasterKey());
    await bench.choose('strong', sealed, MODEL_ID);
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'key_unreadable' });
    expect(stub.requests).toEqual([]);
    expect(await bench.rowsOf(attemptId)).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'key_unreadable',
      detail: 'not_authentic',
    });
  });
});
