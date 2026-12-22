import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { KEY_MARK, resetGates } from '../../../model-layer/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import type { ServiceStub, StubChatAnswer, StubRequest } from '../../../test-service/index.ts';
import { STUB_TOKENS, startServiceStub } from '../../../test-service/index.ts';
import type { CallsBench } from '../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../types/model-calls.ts';
import { CLOCK_START_MS, closeCallsBench, openCallsBench } from '../calls-bench.ts';

// The point against a service over real HTTP: the stub answers as a test orders, and the row is
// read back from the database.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';

// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const PATIENT_CALL_LIMIT_MS = 30_000;
const SILENT_LIMIT_MS = 300;
// What a wait for a request to reach the stub may take at most: before it run the reading of the
// model, the service's gate and the request itself.
const ARRIVAL_LIMIT_MS = 20_000;
// Past the arrival and the call's own limit after it.
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;
// A stopped call is stored with less than its own limit: one that ran into the limit was not
// stopped by its caller, though it would be stored as stopped too.
const STOPPED_MAX_MS = PATIENT_CALL_LIMIT_MS - 5_000;

const GOOD_DATA = {
  items: [
    { n: 1, text: 'first' },
    { n: 2, text: 'second' },
  ],
};
const GOOD = JSON.stringify(GOOD_DATA);
const PROSE = 'No JSON here, only words.';
// An answer cut in the middle of its second line.
const CUT = '{"items":[{"n":1,"text":"first"},{"n":2,"te';
const REFUSED = 'The service refuses this request:';
const KEY_REPEATED = 'Invalid API key provided';

const TOKENS = { inputTokens: STUB_TOKENS.input, outputTokens: STUB_TOKENS.output };

type Schema = typeof translationChunkOutput;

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
  bench.clock.now = CLOCK_START_MS;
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

/** A service that answers each chat request so, chosen for the field; its id in the workspace. */
async function serviceOf(
  chat: (request: StubRequest) => StubChatAnswer,
  field: ModelField = 'strong',
): Promise<{ stub: ServiceStub; serviceId: string }> {
  const stub = await startServiceStub({ apiKey: KEY, models: [{ id: MODEL_ID }], chat });
  started.push(stub);
  const serviceId = await bench.aServiceAt(stub.baseUrl, KEY);
  await bench.choose(field, serviceId, MODEL_ID);
  return { stub, serviceId };
}

function aRequest(fields: Partial<RoleCall<Schema>> = {}): RoleCall<Schema> {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. one\n2. two',
    schema: translationChunkOutput,
    timeoutMs: PATIENT_CALL_LIMIT_MS,
    ...fields,
  };
}

/** The one row the attempt has. */
async function onlyRow() {
  const rows = await bench.rowsOf(attemptId);
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe('a logged call against a service over HTTP', { timeout: TEST_TIMEOUT_MS }, () => {
  test('an answer read as asked leaves a row with its tokens and no text', async () => {
    const { serviceId } = await serviceOf(() => ({ kind: 'text', content: GOOD }));
    expect(await point.call(aRequest())).toEqual({
      kind: 'ok',
      data: GOOD_DATA,
      isRepaired: false,
    });
    expect(await onlyRow()).toEqual({
      id: expect.any(Number),
      attemptId,
      seq: 1,
      field: 'strong',
      serviceId,
      modelId: MODEL_ID,
      outcome: 'ok',
      repaired: false,
      ...TOKENS,
      cachedInputTokens: 0,
      ms: expect.any(Number),
      costUsd: 0,
      response: null,
      errorDetail: null,
      generation: 0,
      createdAt: expect.any(Date),
    });
  });

  test("a call costs what the service's list says of its model", async () => {
    const { serviceId } = await serviceOf(() => ({ kind: 'text', content: GOOD }));
    await bench.price(serviceId, MODEL_ID, { input: 2, output: 4, cacheRead: null });
    expect(await point.call(aRequest())).toMatchObject({ kind: 'ok' });
    // 5 tokens in at 2 USD a million and 7 out at 4.
    expect((await onlyRow())?.costUsd).toBeCloseTo(0.000038, 9);
    expect(point.usage().costUsd).toBeCloseTo(0.000038, 9);
  });

  test('an answer in prose leaves its class, its text and a detail', async () => {
    await serviceOf(() => ({ kind: 'text', content: PROSE }));
    expect(await point.call(aRequest())).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
    });
    expect(await onlyRow()).toMatchObject({
      outcome: 'invalid_json',
      repaired: false,
      response: PROSE,
      errorDetail: expect.stringMatching(/\S/),
      ...TOKENS,
    });
  });

  test('an answer in prose whose lines are read is a repaired one, with its text', async () => {
    await serviceOf(() => ({ kind: 'text', content: PROSE }));
    const result = await point.call(aRequest({ readLines: () => GOOD_DATA }));
    expect(result).toEqual({ kind: 'ok', data: GOOD_DATA, isRepaired: true });
    expect(await onlyRow()).toMatchObject({
      outcome: 'ok',
      repaired: true,
      response: PROSE,
      errorDetail: null,
      ...TOKENS,
    });
  });

  test('an answer with no text has no lines to read and leaves no text', async () => {
    await serviceOf(() => ({ kind: 'text', content: '' }));
    const readLines = vi.fn(() => GOOD_DATA);
    expect(await point.call(aRequest({ readLines }))).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
    });
    expect(readLines).not.toHaveBeenCalled();
    expect(await onlyRow()).toMatchObject({ outcome: 'invalid_json', response: null });
  });

  test.each([
    { name: 'its length cut', finish: 'length', errorClass: 'truncated' },
    { name: 'the content filter ended', finish: 'content_filter', errorClass: 'refusal' },
  ] as const)(
    'an answer $name leaves the class $errorClass, its text and its tokens',
    async ({ finish, errorClass }) => {
      await serviceOf(() => ({ kind: 'text', content: CUT, finish }));
      expect(await point.call(aRequest())).toMatchObject({
        kind: 'failed',
        classified: { errorClass },
      });
      expect(await onlyRow()).toMatchObject({ outcome: errorClass, response: CUT, ...TOKENS });
    },
  );

  test('an error answer leaves its body as the text', async () => {
    const message = 'The workers are resting.';
    await serviceOf(() => ({ kind: 'error', status: 500, message }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'transient' });
    expect(await onlyRow()).toMatchObject({
      outcome: 'transient',
      response: expect.stringContaining(message),
      errorDetail: expect.stringMatching(/\S/),
    });
  });

  test('an error answer that repeats the key leaves its words without the key', async () => {
    const { stub } = await serviceOf((request) => ({
      kind: 'error',
      status: 400,
      message: `${REFUSED} ${request.authorization}`,
    }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'fatal_config' });
    expect(stub.requests.map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
    const row = await onlyRow();
    expect(row).toMatchObject({
      outcome: 'fatal_config',
      response: expect.stringContaining(REFUSED),
      errorDetail: expect.stringContaining(REFUSED),
    });
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  test.each([
    { name: 'read nothing', data: null, kind: 'failed', outcome: 'invalid_json', repaired: false },
    { name: 'read data', data: GOOD_DATA, kind: 'ok', outcome: 'ok', repaired: true },
  ])(
    'a text that repeats the key, whose lines $name, is stored without the key',
    async ({ data, kind, outcome, repaired }) => {
      const { stub } = await serviceOf((request) => ({
        kind: 'text',
        content: `${KEY_REPEATED}: ${request.authorization ?? 'NO KEY HEADER'}`,
      }));
      const readLines = vi.fn((_raw: string) => data);
      expect(await point.call(aRequest({ readLines }))).toMatchObject({ kind });
      expect(stub.requests.map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
      // The lines are read from the text as it came: a line may hold words of the key as its own.
      expect(readLines.mock.calls).toEqual([[`${KEY_REPEATED}: Bearer ${KEY}`]]);
      const row = await onlyRow();
      expect(row).toMatchObject({ outcome, repaired });
      expect(row?.response).toContain(KEY_REPEATED);
      expect(row?.response).toContain(KEY_MARK);
      expect(holdsPieceOf(row, KEY)).toBe(false);
    },
  );

  // The call ends by its own limit whether or not the request has reached the stub, so nothing
  // here waits for the stub's record of it.
  test('a service that never answers leaves a row with no text', async () => {
    await serviceOf(() => ({ kind: 'silent' }));
    expect(await point.call(aRequest({ timeoutMs: SILENT_LIMIT_MS }))).toEqual({
      kind: 'waits',
      reason: 'timeout',
    });
    expect(await onlyRow()).toMatchObject({ outcome: 'timeout', response: null });
  });

  test('a call its caller stops leaves a row that says so, and ends at the stop', async () => {
    const { stub } = await serviceOf(() => ({ kind: 'silent' }));
    const stop = new AbortController();
    const pending = point.call(aRequest({ signal: stop.signal }));
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1), { timeout: ARRIVAL_LIMIT_MS });
    stop.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    const row = await onlyRow();
    expect(row).toMatchObject({ outcome: 'aborted', response: null, errorDetail: null });
    expect(row?.ms).toBeLessThan(STOPPED_MAX_MS);
    expect(await bench.holdOfField('strong')).toBeNull();
  });

  test("a stop whose reason reads like a service's refusal is a stop all the same", async () => {
    const { stub } = await serviceOf(() => ({ kind: 'silent' }));
    const stop = new AbortController();
    const pending = point.call(aRequest({ signal: stop.signal }));
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1), { timeout: ARRIVAL_LIMIT_MS });
    stop.abort(new Error('the content_filter refused another part of this scene'));
    expect(await pending).toEqual({ kind: 'aborted' });
    const row = await onlyRow();
    expect(row).toMatchObject({ outcome: 'aborted', response: null, errorDetail: null });
    expect(row?.ms).toBeLessThan(STOPPED_MAX_MS);
  });

  test("a call goes to its own field's service", async () => {
    const strong = await serviceOf(() => ({ kind: 'text', content: GOOD }), 'strong');
    const junior = await serviceOf(() => ({ kind: 'text', content: GOOD }), 'junior');
    expect(await point.call(aRequest({ field: 'junior' }))).toMatchObject({ kind: 'ok' });
    expect(await onlyRow()).toMatchObject({ field: 'junior', serviceId: junior.serviceId });
    expect(junior.stub.requests).toHaveLength(1);
    expect(strong.stub.requests).toEqual([]);
  });

  test("an attempt's calls are numbered from one", async () => {
    await serviceOf(() => ({ kind: 'text', content: GOOD }));
    for (let calls = 0; calls < 3; calls++) {
      expect(await point.call(aRequest())).toMatchObject({ kind: 'ok' });
    }
    expect((await bench.rowsOf(attemptId)).map((row) => row.seq)).toEqual([1, 2, 3]);
  });
});
