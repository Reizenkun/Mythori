import { randomUUIDv7 } from 'node:crypto';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelChoiceParams } from '@mythori/shared/types/model-choices.ts';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { modelServices } from '../../../database/index.ts';
import { encryptServiceKey, randomMasterKey } from '../../../keys/index.ts';
import { resolveModel } from '../../../model-choices/index.ts';
import type {
  CallUsage,
  ErrorClass,
  RequestOption,
  StructuredCallResult,
  structuredCall,
} from '../../../model-layer/index.ts';
import type { Claimed } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { FIRST_PAUSE_MS } from '../../tools/hold-rule.ts';
import type { CallsBench } from '../../types/calls-bench.ts';
import type { RoleCall } from '../../types/model-calls.ts';
import { CLOCK_START_MS, closeCallsBench, openCallsBench } from '../calls-bench.ts';

// The order of a call: what is read before it, what it is asked with, and what becomes of its
// result. A stand-in answers in place of the call, so no request leaves.

const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

/** How long the calls under way may take to reach the stand-in. */
const STAND_IN_CALLED_LIMIT_MS = 20_000;
const TEST_TIMEOUT_MS = 60_000;

const DATA = { items: [{ n: 1, text: '字 жзи αβγ' }] };
const RAW = '文 клм, δεζ. 字 αβγ, жзи.';
const ERROR_BODY = '{"error":{"message":"The workers are resting."}}';
const DETAIL = 'why it failed';

type Schema = typeof translationChunkOutput;
type CallOptions = Parameters<typeof structuredCall>[0];
type CallResult = StructuredCallResult<unknown>;

let bench: CallsBench;
let claimed: Claimed;

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  bench.clock.now = CLOCK_START_MS;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
}, TEST_ROWS_TIMEOUT_MS);

afterEach(() => {
  expect(bench.faults.splice(0)).toEqual([]);
});

/** A call in place of structuredCall that answers as given, and the options of each call it got. */
function standIn(answer: () => CallResult | Promise<CallResult> = read): {
  asked: CallOptions[];
  call: typeof structuredCall;
} {
  const asked: CallOptions[] = [];
  const call = async (options: CallOptions): Promise<CallResult> => {
    asked.push(options);
    return answer();
  };
  return { asked, call: call as typeof structuredCall };
}

function read(usage: CallUsage = { ms: 1 }): CallResult {
  return { kind: 'ok', data: DATA, usage };
}

function failed(
  errorClass: ErrorClass,
  texts: { raw?: string; errorBody?: string; leftOut?: RequestOption[] } = {},
  usage: CallUsage = { ms: 1 },
): CallResult {
  return { kind: 'failed', classified: { errorClass, detail: DETAIL }, usage, ...texts };
}

function aRequest(fields: Partial<RoleCall<Schema>> = {}): RoleCall<Schema> {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. αβγ жзи 字',
    schema: translationChunkOutput,
    ...fields,
  };
}

/** The field's choice, with a service of its own whose key is the test's. */
async function chosen(
  field: 'strong' | 'junior',
  modelId: string,
  params?: ModelChoiceParams,
): Promise<string> {
  const serviceId = await bench.aServiceAt(ADDRESS, KEY);
  await bench.choose(field, serviceId, modelId, params);
  return serviceId;
}

describe('before the call', { timeout: TEST_TIMEOUT_MS }, () => {
  test('a request stopped before it began asks for nothing, not even its model', async () => {
    const { asked, call } = standIn();
    const point = bench.calls(call).ofAttempt(claimed);
    const signal = AbortSignal.abort();
    expect(await point.call(aRequest({ signal }))).toEqual({ kind: 'aborted' });
    expect(asked).toEqual([]);
    expect(await bench.rowsOf(claimed.attemptId)).toEqual([]);
    // The field has no model: a reading of it would have written a hold.
    expect(await bench.holdOfField('strong')).toBeNull();
  });

  test('a request stopped while its model is read makes no call', async () => {
    await chosen('strong', 'model-a');
    const { asked, call } = standIn();
    const stop = new AbortController();
    const pending = bench
      .calls(call)
      .ofAttempt(claimed)
      .call(aRequest({ signal: stop.signal }));
    stop.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(asked).toEqual([]);
    expect(await bench.rowsOf(claimed.attemptId)).toEqual([]);
  });

  test('a field with no model is asked again once it has one', async () => {
    const { asked, call } = standIn();
    const point = bench.calls(call).ofAttempt(claimed);
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'no_model' });
    expect(asked).toEqual([]);
    expect(await bench.rowsOf(claimed.attemptId)).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'no_model' });
    await chosen('strong', 'model-a');
    bench.clock.now += FIRST_PAUSE_MS;
    expect(await point.call(aRequest())).toMatchObject({ kind: 'ok' });
    expect(asked).toHaveLength(1);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([{ seq: 1 }]);
    expect(await bench.holdOfField('strong')).toBeNull();
  });

  test('two calls at once share the model and take a number each', async () => {
    await chosen('strong', 'model-a');
    const together = Promise.withResolvers<CallResult>();
    const { asked, call } = standIn(() => together.promise);
    const point = bench.calls(call).ofAttempt(claimed);
    const pending = Promise.all([point.call(aRequest()), point.call(aRequest())]);
    await vi.waitFor(() => expect(asked).toHaveLength(2), { timeout: STAND_IN_CALLED_LIMIT_MS });
    // One promise lets both go, so both end in the same turn.
    together.resolve(read());
    expect(await pending).toMatchObject([{ kind: 'ok' }, { kind: 'ok' }]);
    expect(asked[0]?.model).toBeDefined();
    expect(asked[0]?.model).toBe(asked[1]?.model);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([{ seq: 1 }, { seq: 2 }]);
  });

  test('an attempt keeps the model of its first call, and the next one reads it anew', async () => {
    const serviceId = await chosen('strong', 'model-a');
    const { asked, call } = standIn();
    const calls = bench.calls(call);
    const point = calls.ofAttempt(claimed);
    await point.call(aRequest());
    await bench.choose('strong', serviceId, 'model-b');
    await point.call(aRequest());
    expect(asked[1]?.model).toBe(asked[0]?.model);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { modelId: 'model-a' },
      { modelId: 'model-a' },
    ]);
    const next = await bench.claimNew();
    await calls.ofAttempt(next).call(aRequest());
    expect(asked[2]?.model).toMatchObject({ modelId: 'model-b' });
    expect(await bench.rowsOf(next.attemptId)).toMatchObject([{ modelId: 'model-b' }]);
  });

  test('a key that cannot be read makes its role wait, and is read again by the next call', async () => {
    const serviceId = await bench.aServiceAt(ADDRESS, KEY, randomMasterKey());
    await bench.choose('strong', serviceId, 'model-a');
    const { asked, call } = standIn();
    const point = bench.calls(call).ofAttempt(claimed);
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'key_unreadable' });
    expect(asked).toEqual([]);
    expect(await bench.rowsOf(claimed.attemptId)).toEqual([]);
    const { cipher } = encryptServiceKey(bench.masterKey, KEY);
    await bench.db
      .update(modelServices)
      .set({ keyCipher: cipher })
      .where(eq(modelServices.id, serviceId));
    bench.clock.now += FIRST_PAUSE_MS;
    expect(await point.call(aRequest())).toMatchObject({ kind: 'ok' });
    expect(asked).toHaveLength(1);
  });

  test('a request and a claim changed while the call runs change nothing of it', async () => {
    const serviceId = await chosen('strong', 'model-a');
    const { asked, call } = standIn(() => failed('invalid_json', { raw: RAW }));
    const given = { ...claimed, job: { ...claimed.job } };
    const point = bench.calls(call).ofAttempt(given);
    const request = aRequest({ readLines: () => DATA });
    const pending = point.call(request);
    given.attemptId = randomUUIDv7();
    given.job.workspaceId = randomUUIDv7();
    request.field = 'junior';
    request.system = 'another system';
    request.user = 'another user';
    request.readLines = () => null;
    expect(await pending).toEqual({ kind: 'ok', data: DATA, isRepaired: true });
    expect(asked).toMatchObject([{ system: 'Translate each line.', user: '1. αβγ жзи 字' }]);
    // The field was not called yet: its model is read by the workspace the claim named.
    await bench.choose('junior', serviceId, 'model-b');
    expect(await point.call(aRequest({ field: 'junior' }))).toMatchObject({ kind: 'failed' });
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { seq: 1, field: 'strong' },
      { seq: 2, field: 'junior' },
    ]);
  });
});

describe('what the call is asked with', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each<{ name: string; params: ModelChoiceParams; reached: Partial<CallOptions> }>([
    { name: 'a temperature of 0', params: { temperature: 0 }, reached: { temperature: 0 } },
    { name: 'no temperature sent', params: { temperature: null }, reached: { temperature: null } },
    { name: 'no temperature set', params: {}, reached: { temperature: 0.7 } },
    { name: 'its own room', params: { maxOutputTokens: 500 }, reached: { maxOutputTokens: 500 } },
    { name: 'no room set', params: {}, reached: { maxOutputTokens: 1000 } },
  ])("a choice with $name goes before the request's", async ({ params, reached }) => {
    await chosen('strong', 'model-a', params);
    const { asked, call } = standIn();
    const request = aRequest({ temperature: 0.7, maxOutputTokens: 1000 });
    await bench.calls(call).ofAttempt(claimed).call(request);
    expect(asked).toMatchObject([reached]);
  });

  test("the model's own ways and the request's words reach the call", async () => {
    await chosen('strong', 'model-a', { reasoning: 'low', serviceTier: 'flex' });
    const resolved = await resolveModel(bench.db, bench.masterKey, bench.workspaceId, 'strong');
    const { asked, call } = standIn();
    const { signal } = new AbortController();
    const shown = translationChunkOutput.pick({ items: true });
    const request = aRequest({ shown, timeoutMs: 12_345, signal });
    await bench.calls(call).ofAttempt(claimed).call(request);
    const [options] = asked;
    expect(options?.model).toMatchObject({ modelId: 'model-a' });
    expect(resolved?.structured).toBeDefined();
    expect(options?.structured).toBe(resolved?.structured);
    expect(resolved?.providerOptions).toBeDefined();
    expect(options?.providerOptions).toEqual(resolved?.providerOptions);
    expect(options).toMatchObject({
      system: request.system,
      user: request.user,
      timeoutMs: 12_345,
    });
    expect(options?.schema).toBe(translationChunkOutput);
    expect(options?.shown).toBe(shown);
    expect(options?.signal).toBe(signal);
  });
});

describe('a failure once the caller has stopped', { timeout: TEST_TIMEOUT_MS }, () => {
  /** The call of a request whose caller stops, or not, before the answer comes. */
  async function endedBy(answer: CallResult, isStopped: boolean) {
    await chosen('strong', 'model-a');
    const stop = new AbortController();
    const { asked, call } = standIn(() => {
      if (isStopped) {
        stop.abort();
      }
      return answer;
    });
    const point = bench.calls(call).ofAttempt(claimed);
    const result = await point.call(aRequest({ signal: stop.signal }));
    expect(asked).toHaveLength(1);
    return { result, rows: await bench.rowsOf(claimed.attemptId) };
  }

  test.each([
    { name: 'a service that failed', answer: failed('transient') },
    { name: 'a service that failed after some text', answer: failed('transient', { raw: RAW }) },
    { name: 'a limit', answer: failed('timeout') },
  ])('$name is the stop', async ({ answer }) => {
    const { result, rows } = await endedBy(answer, true);
    expect(result).toEqual({ kind: 'aborted' });
    expect(rows).toMatchObject([{ outcome: 'aborted', response: null, errorDetail: null }]);
  });

  test.each<{ name: string; errorClass: ErrorClass }>([
    { name: 'a refusal', errorClass: 'refusal' },
    { name: 'an answer cut by its length', errorClass: 'truncated' },
    { name: 'an answer that is not JSON', errorClass: 'invalid_json' },
    { name: 'an answer of another shape', errorClass: 'schema_violation' },
    { name: 'an answer with wrong values', errorClass: 'validation' },
  ])('$name stays a failure: $errorClass', async ({ errorClass }) => {
    const { result, rows } = await endedBy(failed(errorClass), true);
    expect(result).toEqual({ kind: 'failed', classified: { errorClass, detail: DETAIL } });
    expect(rows).toMatchObject([{ outcome: errorClass, response: null, errorDetail: DETAIL }]);
  });

  test.each<{ name: string; errorBody?: string; isStopped: boolean }>([
    { name: 'words of the service', errorBody: ERROR_BODY, isStopped: true },
    { name: 'a failure with no stop', isStopped: false },
  ])('$name: the role waits, and the row says transient', async ({ errorBody, isStopped }) => {
    const { result, rows } = await endedBy(failed('transient', { errorBody }), isStopped);
    expect(result).toEqual({ kind: 'waits', reason: 'transient' });
    const response = errorBody ?? null;
    expect(rows).toMatchObject([{ outcome: 'transient', response, errorDetail: DETAIL }]);
  });
});

describe('the reading of lines', { timeout: TEST_TIMEOUT_MS }, () => {
  /** What the reader of lines was given by a call that ended so; it reads nothing. */
  async function textsReadOf(answer: CallResult, kind = 'failed'): Promise<string[]> {
    await chosen('strong', 'model-a');
    const texts: string[] = [];
    const readLines = (raw: string) => {
      texts.push(raw);
      return null;
    };
    const { call } = standIn(() => answer);
    const point = bench.calls(call).ofAttempt(claimed);
    expect(await point.call(aRequest({ readLines }))).toMatchObject({ kind });
    return texts;
  }

  test.each(['invalid_json', 'schema_violation'] as const)(
    'is asked for the text of an answer that failed as %s',
    async (errorClass) => {
      expect(await textsReadOf(failed(errorClass, { raw: RAW }))).toEqual([RAW]);
    },
  );

  test.each([
    { errorClass: 'refusal', kind: 'failed' },
    { errorClass: 'truncated', kind: 'failed' },
    { errorClass: 'validation', kind: 'failed' },
    { errorClass: 'transient', kind: 'waits' },
  ] as const)(
    'is not asked for the text of a call that failed as $errorClass',
    async ({ errorClass, kind }) => {
      expect(await textsReadOf(failed(errorClass, { raw: RAW }), kind)).toEqual([]);
    },
  );

  test('is not asked for an unreadable answer with no text', async () => {
    expect(await textsReadOf(failed('invalid_json'))).toEqual([]);
  });

  test('that gave data makes the call repaired', async () => {
    await chosen('strong', 'model-a');
    const { call } = standIn(() => failed('invalid_json', { raw: RAW }));
    const point = bench.calls(call).ofAttempt(claimed);
    const result = await point.call(aRequest({ readLines: () => DATA }));
    expect(result).toEqual({ kind: 'ok', data: DATA, isRepaired: true });
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { outcome: 'ok', repaired: true, response: RAW, errorDetail: null },
    ]);
    expect(point.usage()).toMatchObject({ calls: 1, repaired: 1, unreadable: 0 });
  });

  test('that gave nothing leaves the failure', async () => {
    await chosen('strong', 'model-a');
    const { call } = standIn(() => failed('schema_violation', { raw: RAW }));
    const point = bench.calls(call).ofAttempt(claimed);
    const classified = { errorClass: 'schema_violation', detail: DETAIL };
    const result = await point.call(aRequest({ readLines: () => null }));
    expect(result).toEqual({ kind: 'failed', classified });
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { outcome: 'schema_violation', repaired: false, response: RAW, errorDetail: DETAIL },
    ]);
    expect(point.usage()).toMatchObject({ calls: 1, repaired: 0, unreadable: 1 });
  });

  test.each([
    { name: 'an error', thrown: new Error('the reader broke') },
    { name: 'undefined', thrown: undefined },
  ])('that threw $name throws it on once the row is written', async ({ thrown }) => {
    await chosen('strong', 'model-a');
    const { call } = standIn(() => failed('invalid_json', { raw: RAW }));
    const point = bench.calls(call).ofAttempt(claimed);
    const readLines = () => {
      throw thrown;
    };
    const [settled] = await Promise.allSettled([point.call(aRequest({ readLines }))]);
    if (settled.status !== 'rejected') {
      throw new Error(`the call ended as ${JSON.stringify(settled.value)}`);
    }
    expect(settled.reason).toBe(thrown);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([
      { outcome: 'invalid_json', repaired: false, response: RAW, errorDetail: DETAIL },
    ]);
    expect(point.usage()).toMatchObject({ calls: 1, unreadable: 1 });
  });
});

describe('the options the request went without', { timeout: TEST_TIMEOUT_MS }, () => {
  const leftOut: RequestOption[] = ['reasoning'];
  const classified = { errorClass: 'truncated', detail: DETAIL };

  test.each<{ name: string; answer: CallResult; result: object }>([
    {
      name: 'an answer names them',
      answer: { ...read(), leftOut },
      result: { kind: 'ok', data: DATA, isRepaired: false, leftOut },
    },
    {
      name: 'an answer with every option sent names none',
      answer: read(),
      result: { kind: 'ok', data: DATA, isRepaired: false },
    },
    {
      name: 'an answer cut by its length names them',
      answer: failed('truncated', { leftOut }),
      result: { kind: 'failed', classified, leftOut },
    },
    {
      name: 'an answer read line by line names them',
      answer: failed('invalid_json', { raw: RAW, leftOut }),
      result: { kind: 'ok', data: DATA, isRepaired: true, leftOut },
    },
  ])('$name', async ({ answer, result }) => {
    await chosen('strong', 'model-a');
    const { call } = standIn(() => answer);
    const point = bench.calls(call).ofAttempt(claimed);
    expect(await point.call(aRequest({ readLines: () => DATA }))).toStrictEqual(result);
  });
});

test("an attempt's usage is the sum of its calls, by the service of the last one", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  await chosen('strong', 'model-a');
  const serviceId = await chosen('junior', 'model-b');
  const answers = [
    failed('invalid_json', { raw: RAW }, { inputTokens: 10, outputTokens: 3, ms: 1 }),
    read({ inputTokens: 200, outputTokens: 40, ms: 1 }),
  ];
  const { call } = standIn(() => answers.shift() ?? failed('fatal_config'));
  const point = bench.calls(call).ofAttempt(claimed);
  expect(point.usage()).toStrictEqual({});
  await point.call(aRequest({ field: 'strong' }));
  await point.call(aRequest({ field: 'junior' }));
  expect(point.usage()).toEqual({
    serviceId,
    modelId: 'model-b',
    inputTokens: 210,
    outputTokens: 43,
    calls: 2,
    unreadable: 1,
    repaired: 0,
  });
});
