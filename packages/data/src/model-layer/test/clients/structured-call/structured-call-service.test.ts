import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import type { ServiceStub, StubChatAnswer } from '../../../../test-service/index.ts';
import { STUB_TOKENS, startServiceStub } from '../../../../test-service/index.ts';
import {
  createLanguageModel,
  providerOptionsFor,
  rememberListed,
} from '../../../clients/provider-factory.ts';
import { structuredCall } from '../../../clients/structured-call.ts';
import { linesRead } from '../../../tools/answer-lines.ts';
import { KEY_MARK, withoutKeyOf } from '../../../tools/key-free.ts';
import { gateOf, resetGates } from '../../../tools/service-gate.ts';
import type { CallParams } from '../../../types/provider-factory.ts';
import type { StructuredCallResult } from '../../../types/structured-call.ts';
import { between, passes } from './gate-passes.ts';

// The call against a service over real HTTP: the stub answers as a test orders, and the model
// is the one the model layer makes, with no fetch of the test's own.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const WRONG_KEY = 'sk-test-another-key-0123456789';

// Such as a local service is given for a key.
const WORDY_KEY = 'sk-no-key-required';

const MODEL_ID = 'model-a';

// How long a call waits for an answer that comes; a silent service is waited for less.
const CALL_LIMIT_MS = 3000;
const SILENT_LIMIT_MS = 300;

// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const PATIENT_CALL_LIMIT_MS = 30_000;
const PATIENT_TEST_TIMEOUT_MS = 40_000;

// What a wait for a request to reach the stub may take at most.
const ARRIVAL_LIMIT_MS = 2000;

const GOOD_DATA = {
  items: [
    { n: 1, text: '字 жзи αβγ' },
    { n: 2, text: '文 клм δεζ' },
  ],
};
const GOOD = JSON.stringify(GOOD_DATA);

// The comma and the quote before `mergeWithNext` are lost: JSON cannot read it, a line at a
// time can.
const LOST_COMMA =
  '{"items":[{"n":1,"text":"字 жзи αβγ,"mergeWithNext":true},{"n":2,"text":"文 клм δεζ"}]}';

const OTHER_SHAPE = JSON.stringify({ lines: GOOD_DATA.items });

const PROSE = '文 клм, δεζ. 字 αβγ, жзи.';

// An answer cut by the token limit in the middle of its second line.
const CUT = '{"items":[{"n":1,"text":"字 жзи αβγ"},{"n":2,"te';

// An answer that is no stream, cut inside its first choice.
const CUT_BODY = '{"id":"stub","object":"chat.completion","choices":[{"mess';

// The tokens a stream of the stub counts, as the call reports them.
const TOKENS = { inputTokens: STUB_TOKENS.input, outputTokens: STUB_TOKENS.output };

const started: ServiceStub[] = [];

/** A service that plays `first`, then each of `later` in turn, the last one again after them. */
async function serviceThatPlays(
  first: StubChatAnswer,
  ...later: StubChatAnswer[]
): Promise<ServiceStub> {
  const answers = [first, ...later];
  let asked = 0;
  const stub = await startServiceStub({
    apiKey: KEY,
    models: [{ id: MODEL_ID }],
    chat: () => {
      const index = Math.min(asked, later.length);
      asked++;
      const answer = answers[index];
      // The index stops at the last answer: the check only tells the type so.
      if (answer === undefined) throw new Error(`no answer at ${index}`);
      return answer;
    },
  });
  started.push(stub);
  return stub;
}

function modelAt(stub: ServiceStub, apiKey = KEY): ReturnType<typeof createLanguageModel> {
  return createLanguageModel(
    'service-a',
    { kind: 'openai-compatible', name: 'stub', baseUrl: stub.baseUrl, apiKey },
    MODEL_ID,
  );
}

function translate(
  model: ReturnType<typeof createLanguageModel>,
  options: { structured?: 'native' | 'prompt'; timeoutMs?: number } = {},
): Promise<StructuredCallResult<unknown>> {
  return structuredCall({
    model,
    system: 'Translate each line.',
    user: '1. αβγ жзи 字\n2. δεζ клм 文',
    schema: translationChunkOutput,
    structured: options.structured ?? 'prompt',
    timeoutMs: options.timeoutMs ?? CALL_LIMIT_MS,
  });
}

/** The body of the stub's error answer with the message. */
function errorBodyOf(message: string): string {
  return JSON.stringify({ error: { message } });
}

/** The answer's text a failed call kept; undefined for any other result. */
function rawOf(result: StructuredCallResult<unknown>): string | undefined {
  return result.kind === 'failed' ? result.raw : undefined;
}

beforeEach(resetGates);

afterEach(async () => {
  await Promise.all(started.map((stub) => stub.close()));
  started.length = 0;
});

describe('the call against a service over HTTP', () => {
  test.each([
    { structured: 'prompt', responseFormat: undefined },
    { structured: 'native', responseFormat: { type: 'json_object' } },
  ] as const)(
    'reads an answer by the schema, asked for it the $structured way',
    async ({ structured, responseFormat }) => {
      const stub = await serviceThatPlays({ kind: 'text', content: GOOD });
      const result = await translate(modelAt(stub), { structured });
      expect(result).toMatchObject({ kind: 'ok', data: GOOD_DATA, usage: TOKENS });
      expect(stub.requests).toHaveLength(1);
      const [request] = stub.requests;
      expect(request).toMatchObject({
        method: 'POST',
        path: '/v1/chat/completions',
        authorization: `Bearer ${KEY}`,
      });
      expect(request?.body?.model).toBe(MODEL_ID);
      expect(request?.body?.stream).toBe(true);
      expect(request?.body?.response_format).toEqual(responseFormat);
    },
  );

  test('keeps an answer with a lost comma as invalid JSON, and each of its lines reads', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: LOST_COMMA });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
      usage: TOKENS,
      raw: LOST_COMMA,
    });
    expect(linesRead(rawOf(result))).toEqual({
      items: [
        { n: 1, text: '字 жзи αβγ,', mergeWithNext: true },
        { n: 2, text: '文 клм δεζ' },
      ],
    });
  });

  test('keeps an answer of another shape as a schema violation, and each of its lines reads', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: OTHER_SHAPE });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'schema_violation' },
      usage: TOKENS,
      raw: OTHER_SHAPE,
    });
    expect(linesRead(rawOf(result))).toEqual(GOOD_DATA);
  });

  test('keeps an answer in prose as invalid JSON, and no line reads', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: PROSE });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
      raw: PROSE,
    });
    expect(linesRead(rawOf(result))).toBeNull();
  });

  test('gives an answer that finished with no text as invalid JSON, with no text', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: '' });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'invalid_json' } });
    expect(result).not.toHaveProperty('raw');
  });

  test.each([
    {
      name: '500',
      answer: { kind: 'error', status: 500, message: 'Internal error' },
      classified: { errorClass: 'transient', detail: 'HTTP 500' },
    },
    {
      name: '503',
      answer: { kind: 'error', status: 503, message: 'Overloaded' },
      classified: { errorClass: 'transient', detail: 'HTTP 503' },
    },
    {
      name: '402 for no credits',
      answer: { kind: 'error', status: 402, message: 'no credits' },
      classified: { errorClass: 'fatal_config', detail: 'billing: no credits' },
    },
    {
      name: '404',
      answer: { kind: 'error', status: 404, message: 'model not found' },
      classified: {
        errorClass: 'fatal_config',
        detail: 'HTTP 404: the model or endpoint does not exist',
      },
    },
  ] as const)(
    'gives a refusal with $name as $classified.errorClass, with its body, sent once',
    async ({ answer, classified }) => {
      const stub = await serviceThatPlays(answer);
      const result = await translate(modelAt(stub));
      expect(result).toEqual({
        kind: 'failed',
        classified,
        usage: { ms: expect.any(Number) },
        errorBody: errorBodyOf(answer.message),
      });
      expect(result).not.toHaveProperty('raw');
      expect(stub.requests).toHaveLength(1);
    },
  );

  test('gives a key the service rejects as fatal_config, and the service saw that key', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: GOOD });
    const result = await translate(modelAt(stub, WRONG_KEY));
    expect(result).toEqual({
      kind: 'failed',
      classified: { errorClass: 'fatal_config', detail: 'HTTP 401: the key was rejected' },
      usage: { ms: expect.any(Number) },
      errorBody: errorBodyOf('invalid api key'),
    });
    expect(stub.requests.map((request) => request.authorization)).toEqual([`Bearer ${WRONG_KEY}`]);
  });

  test('gives a refusal that repeats the key without the key', {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const stub = await startServiceStub({
      apiKey: KEY,
      models: [{ id: MODEL_ID }],
      chat: (request) => ({
        kind: 'error',
        status: 400,
        message: request.authorization ?? 'NO KEY HEADER',
      }),
    });
    started.push(stub);
    const result = await translate(modelAt(stub), { timeoutMs: PATIENT_CALL_LIMIT_MS });
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'fatal_config', detail: expect.stringContaining(KEY_MARK) },
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
  });

  test('keeps the body of an error answer that repeats the key without the key', {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const stub = await startServiceStub({
      apiKey: KEY,
      models: [{ id: MODEL_ID }],
      chat: (request) => ({ kind: 'error', status: 500, message: request.authorization ?? '' }),
    });
    started.push(stub);
    const result = await translate(modelAt(stub), { timeoutMs: PATIENT_CALL_LIMIT_MS });
    expect(result).toMatchObject({
      kind: 'failed',
      errorBody: expect.stringContaining(KEY_MARK),
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
  });

  test('keeps an error that came with status 200 and no stream, without the key it repeats', {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const stub = await startServiceStub({
      apiKey: KEY,
      models: [{ id: MODEL_ID }],
      chat: (request) => ({
        kind: 'error',
        status: 200,
        message: `the provider gave up on ${request.authorization ?? 'NO KEY HEADER'}`,
      }),
    });
    started.push(stub);
    const result = await translate(modelAt(stub), { timeoutMs: PATIENT_CALL_LIMIT_MS });
    const words = `the provider gave up on Bearer ${KEY_MARK}`;
    expect(result).toEqual({
      kind: 'failed',
      classified: { errorClass: 'transient', detail: `HTTP 200 with an error: ${words}` },
      usage: { ms: expect.any(Number) },
      errorBody: errorBodyOf(words),
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
    expect(stub.requests).toHaveLength(1);
  });

  test('keeps the text of an answer that repeats the key as it came, and its detail without the key', {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const stub = await startServiceStub({
      apiKey: KEY,
      models: [{ id: MODEL_ID }],
      chat: (request) => ({
        kind: 'text',
        content: `Invalid API key provided: ${request.authorization ?? 'NO KEY HEADER'}`,
      }),
    });
    started.push(stub);
    const result = await translate(modelAt(stub), { timeoutMs: PATIENT_CALL_LIMIT_MS });
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json', detail: expect.stringContaining(KEY_MARK) },
    });
    const classified = result.kind === 'failed' ? result.classified : undefined;
    expect(holdsPieceOf(classified, KEY)).toBe(false);
    expect(rawOf(result)).toBe(`Invalid API key provided: Bearer ${KEY}`);
  });

  // Why that text is not cleaned: a line of the game may hold a piece of the key as its own words.
  test("reads a line whose words also stand in the service's key", {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const answer =
      '{"items":[{"n":1,"text":"A key is required,"mergeWithNext":true},{"n":2,"text":"文 клм δεζ"}]}';
    const stub = await startServiceStub({
      apiKey: WORDY_KEY,
      models: [{ id: MODEL_ID }],
      chat: () => ({ kind: 'text', content: answer }),
    });
    started.push(stub);
    const model = modelAt(stub, WORDY_KEY);
    const result = await translate(model, { timeoutMs: PATIENT_CALL_LIMIT_MS });
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
      raw: answer,
    });
    expect(linesRead(rawOf(result))).toEqual({
      items: [
        { n: 1, text: 'A key is required,', mergeWithNext: true },
        { n: 2, text: '文 клм δεζ' },
      ],
    });
    expect(withoutKeyOf(model, answer)).not.toBe(answer);
  });

  test('gives a stream the content filter ended as a refusal, with its tokens', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: '', finish: 'content_filter' });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'refusal', detail: 'finish: content-filter' },
      usage: TOKENS,
    });
  });

  test('gives a text the content filter cut as a refusal, with its tokens and the text', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: CUT, finish: 'content_filter' });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'refusal', detail: 'finish: content-filter' },
      usage: TOKENS,
      raw: CUT,
    });
  });

  test('gives a request refused by the content policy as a refusal, in the service words', async () => {
    const message = 'The request was rejected by the content_policy of the service.';
    const stub = await serviceThatPlays({ kind: 'error', status: 400, message });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'refusal', detail: expect.stringContaining(message) },
    });
  });

  test.each<{ name: string; headers: Record<string, string> }>([
    { name: 'retry-after-ms', headers: { 'retry-after-ms': '300' } },
    {
      name: 'the x-ratelimit pair',
      headers: { 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '300ms' },
    },
  ])('waits out a rate limit told by $name at the gate, and is answered', async ({ headers }) => {
    const stub = await serviceThatPlays(
      { kind: 'error', status: 429, message: 'Too many requests', headers },
      { kind: 'text', content: GOOD },
    );
    const model = modelAt(stub);
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    const refused = vi.spyOn(gate, 'refused');
    const passed = passes(model);
    const result = await translate(model);
    expect(result).toMatchObject({ kind: 'ok', data: GOOD_DATA });
    expect(stub.requests).toHaveLength(2);
    expect(refused.mock.calls).toEqual([[300, undefined]]);
    expect(between(passed, 1, 0)).toBeGreaterThanOrEqual(300);
  });

  test('gives up on a service that never answers at the call limit, as a timeout', async () => {
    const stub = await serviceThatPlays({ kind: 'silent' });
    const result = await translate(modelAt(stub), { timeoutMs: SILENT_LIMIT_MS });
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'timeout', waitedMs: SILENT_LIMIT_MS },
    });
    expect(result).not.toHaveProperty('raw');
    expect(result).not.toHaveProperty('errorBody');
    // The stub records a request once its whole body came: on a loaded machine, after the call
    // gave up.
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1), { timeout: ARRIVAL_LIMIT_MS });
  });

  test('gives an answer cut by its length as truncated, with its tokens and the cut text', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: CUT, finish: 'length' });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'truncated', detail: 'output hit the token limit' },
      usage: TOKENS,
      raw: CUT,
    });
  });

  test('gives an answer that spent its length before any text as truncated, with no text', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: '', finish: 'length' });
    const result = await translate(modelAt(stub));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'truncated' },
      usage: TOKENS,
    });
    expect(result).not.toHaveProperty('raw');
  });
});

// The errors are the runtime's own, of a real socket. Whether it calls a destroyed connection closed
// or reset is its choice.
describe('a connection that fails over HTTP', { timeout: PATIENT_TEST_TIMEOUT_MS }, () => {
  const patient = { timeoutMs: PATIENT_CALL_LIMIT_MS };

  test('broken in a stream: the detail tells the cause', async () => {
    const stub = await serviceThatPlays({ kind: 'broken', at: 'stream', content: CUT });
    const result = await translate(modelAt(stub), patient);
    expect(result).toMatchObject({
      kind: 'failed',
      classified: {
        errorClass: 'transient',
        detail: expect.stringMatching(/: terminated: (other side closed|read ECONNRESET)$/),
      },
    });
    // How much of the text is kept depends on how far the reader had come: all of it or none.
    expect([CUT, undefined]).toContain(rawOf(result));
  });

  test('broken in an answer that is no stream: the detail tells the cause', async () => {
    const stub = await serviceThatPlays({ kind: 'broken', at: 'body', body: CUT_BODY });
    const result = await translate(modelAt(stub), patient);
    expect(result).toMatchObject({
      kind: 'failed',
      classified: {
        errorClass: 'transient',
        detail: expect.stringMatching(/: terminated: (other side closed|read ECONNRESET)$/),
      },
    });
    expect(result).not.toHaveProperty('raw');
  });

  test('broken before any byte: the detail tells the cause', async () => {
    const stub = await serviceThatPlays({ kind: 'broken', at: 'start' });
    const result = await translate(modelAt(stub), patient);
    expect(result).toMatchObject({
      kind: 'failed',
      classified: {
        errorClass: 'transient',
        detail: expect.stringMatching(/(other side closed|read ECONNRESET)$/),
      },
    });
    expect(result).not.toHaveProperty('raw');
  });

  test('refused: the detail tells the cause', async () => {
    const stub = await serviceThatPlays({ kind: 'text', content: GOOD });
    const model = modelAt(stub);
    await stub.close();
    const result = await translate(model, patient);
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'transient', detail: expect.stringContaining('ECONNREFUSED') },
    });
  });
});

describe('the limit of an answer whose model thinks', () => {
  const MANDATORY = 'Reasoning is mandatory for this endpoint and cannot be disabled.';

  interface Thinking {
    kind: 'openrouter' | 'openai-compatible';
    reasoning?: CallParams['reasoning'];
    listed?: Parameters<typeof rememberListed>[1];
  }

  /**
   * A model whose service refuses to turn its reasoning off: a call of it with the step's 8,000
   * tokens, and the effort and the limit of each request it got so far.
   */
  async function thinkingModel({ kind, reasoning, listed = null }: Thinking) {
    const stub = await startServiceStub({
      apiKey: KEY,
      models: [{ id: MODEL_ID }],
      chat: ({ body }) =>
        body?.reasoning_effort === 'none'
          ? { kind: 'error', status: 400, message: MANDATORY }
          : { kind: 'text', content: GOOD },
    });
    started.push(stub);
    const provider = { kind, name: 'stub', baseUrl: stub.baseUrl, apiKey: KEY };
    const model = createLanguageModel('service-a', provider, MODEL_ID);
    rememberListed(model, listed);
    const call = () =>
      structuredCall({
        model,
        system: 'Translate each line.',
        user: '1. αβγ жзи 字\n2. δεζ клм 文',
        schema: translationChunkOutput,
        structured: 'prompt',
        maxOutputTokens: 8000,
        providerOptions: providerOptionsFor(provider, MODEL_ID, { reasoning }),
        timeoutMs: PATIENT_CALL_LIMIT_MS,
      });
    const asked = () =>
      stub.requests.map(({ body }) => [body?.reasoning_effort ?? null, body?.max_tokens]);
    return { call, asked };
  }

  const reasons = { reasons: true, maxOutputTokens: null };
  const unknown = { kind: 'openai-compatible', reasoning: 'none' } as const;
  test.each<[string, Thinking, [string | null, number][]]>([
    ['an effort', { kind: 'openrouter', reasoning: 'medium' }, [['medium', 12_800]]],
    ['a model listed as reasoning', { kind: 'openrouter', listed: reasons }, [[null, 20_000]]],
    [
      'a model listed with the length of its answer',
      { kind: 'openrouter', listed: { ...reasons, maxOutputTokens: 16_384 } },
      [[null, 16_384]],
    ],
    ['a model its list does not speak of', { kind: 'openrouter' }, [[null, 8000]]],
    // The second request goes without the refused setting.
    [
      'a service that may not count it',
      unknown,
      [
        ['none', 8000],
        [null, 8000],
      ],
    ],
  ])('fits %s', { timeout: PATIENT_TEST_TIMEOUT_MS }, async (_, thinking, requests) => {
    const { call, asked } = await thinkingModel(thinking);
    expect((await call()).kind).toBe('ok');
    expect(asked()).toEqual(requests);
  });

  test('grows for a model of OpenRouter that would not go without reasoning, in its later calls too', {
    timeout: PATIENT_TEST_TIMEOUT_MS,
  }, async () => {
    const { call, asked } = await thinkingModel({ kind: 'openrouter', reasoning: 'none' });
    expect((await call()).kind).toBe('ok');
    const first = [
      ['none', 8000],
      [null, 20_000],
    ];
    expect(asked()).toEqual(first);
    expect((await call()).kind).toBe('ok');
    expect(asked()).toEqual([...first, [null, 20_000]]);
  });
});
