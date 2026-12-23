import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import { createLanguageModel } from '../../../clients/provider-factory.ts';
import { structuredCall } from '../../../clients/structured-call.ts';
import { KEY_MARK, rememberKey } from '../../../tools/key-free.ts';
import { resetGates } from '../../../tools/service-gate.ts';
import type { ProviderKind } from '../../../types/provider-factory.ts';
import type { StructuredCallOptions } from '../../../types/structured-call.ts';

// A failed call's words about its failure (`classified.detail`) leave without the service's key,
// whatever the service or the connection said of it. The model's own text is not cleaned: the rows
// for that are in structured-call-service.test.ts. The service here is a fetch that writes the key
// it was sent into its answer.

// Made-up keys, shaped like a service's.
const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
const OTHER_KEY = 'sk-another-90b7d2e8c1f6a5d4b3';
// What the answer holds when no key came: no test may pass for want of one.
const NO_KEY_HEADER = 'NO KEY HEADER';

const ADDRESS = 'https://service.example/v1';
const MODEL_ID = 'model-a';
const DETAIL_CHARACTERS = 300;

// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const CALL_LIMIT_MS = 30_000;
const TEST_TIMEOUT_MS = 40_000;

/** What the service does with a request, given the key it came with; it may throw, as fetch does. */
type Echo = (key: string) => Response;

function echoFetch(answer: Echo): typeof fetch {
  return async (_input, init) => {
    const headers = new Headers(init?.headers);
    const sent =
      headers.get('authorization') ?? headers.get('x-api-key') ?? headers.get('x-goog-api-key');
    return answer(sent ?? NO_KEY_HEADER);
  };
}

function errorAnswer(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status });
}

const refusedKey: Echo = (key) => errorAnswer(400, `API key not valid: ${key}`);
// The detail keeps the first 300 characters of the body, which end inside the key.
const cutInsideKey: Echo = (key) => new Response('x'.repeat(285) + key, { status: 400 });
const refusedByPolicy: Echo = (key) => errorAnswer(403, `content policy violation for ${key}`);
const overRate: Echo = (key) => errorAnswer(429, `too many requests for ${key}`);
const unsent: Echo = (key) => {
  throw new TypeError(`proxy: bad header ${key}`);
};
// The SDK repeats the first cause in its own words: the key stands in the one below it.
const unsentDeeper: Echo = (key) => {
  const cause = new Error(`bad header ${key}`);
  throw new TypeError('fetch failed', { cause: new Error('the request was not sent', { cause }) });
};

function callOptions(model: unknown): StructuredCallOptions<typeof translationChunkOutput> {
  return {
    model,
    system: 'Translate each line.',
    user: '1. αβγ жзи 字',
    schema: translationChunkOutput,
    structured: 'prompt',
    timeoutMs: CALL_LIMIT_MS,
  };
}

function modelOf(kind: ProviderKind, answer: Echo, apiKey = KEY): unknown {
  const provider = { kind, name: 'echo', baseUrl: ADDRESS, apiKey };
  return createLanguageModel('service-a', provider, MODEL_ID, echoFetch(answer));
}

/** A model the model layer did not make: no gate waits a rate limit out, and no key is remembered. */
function plainModelOf(answer: Echo): object {
  const service = createOpenAICompatible({
    name: 'echo',
    baseURL: ADDRESS,
    apiKey: KEY,
    fetch: echoFetch(answer),
  });
  return service(MODEL_ID);
}

beforeEach(resetGates);

describe('a failed call leaves without the key', { timeout: TEST_TIMEOUT_MS }, () => {
  const cases = [
    { name: 'an answer 400 that repeats it', answer: refusedKey, errorClass: 'fatal_config' },
    { name: 'an answer 400 cut inside it', answer: cutInsideKey, errorClass: 'fatal_config' },
    { name: 'a refusal by policy that repeats it', answer: refusedByPolicy, errorClass: 'refusal' },
    { name: 'an error of fetch that quotes it', answer: unsent, errorClass: 'transient' },
    { name: 'a deeper cause that quotes it', answer: unsentDeeper, errorClass: 'transient' },
  ];
  const rows = serviceKind.options.flatMap((kind) => cases.map((row) => ({ kind, ...row })));

  test.each(rows)('of $kind: $name', async ({ kind, answer, errorClass }) => {
    const result = await structuredCall(callOptions(modelOf(kind, answer)));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass, detail: expect.stringContaining(KEY_MARK) },
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
  });

  test('of a model remembered by hand: an answer 429 that repeats it', async () => {
    const model = plainModelOf(overRate);
    rememberKey(model, KEY);
    const result = await structuredCall(callOptions(model));
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'rate_limit', detail: expect.stringContaining(KEY_MARK) },
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
  });

  test('whose options got another model while it waited: it is the first model that is asked', async () => {
    const options = callOptions(modelOf('openai-compatible', refusedKey));
    const pending = structuredCall(options);
    options.model = modelOf('openai-compatible', refusedKey, OTHER_KEY);
    const result = await pending;
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { detail: expect.stringContaining(KEY_MARK) },
    });
    expect(holdsPieceOf(result, KEY)).toBe(false);
    expect(holdsPieceOf(result, OTHER_KEY)).toBe(false);
  });
});

// The rows above mean something only while these hold: the key does reach a failure's words.
describe('without the key remembered', { timeout: TEST_TIMEOUT_MS }, () => {
  async function detailOf(answer: Echo): Promise<string> {
    const result = await structuredCall(callOptions(plainModelOf(answer)));
    if (result.kind !== 'failed') throw new Error('the call did not fail');
    return result.classified.detail;
  }

  test('an answer that repeats the key leaves with the whole key', async () => {
    expect(await detailOf(refusedKey)).toContain(KEY);
  });

  test('a deeper cause that quotes the key leaves with the whole key', async () => {
    expect(await detailOf(unsentDeeper)).toContain(KEY);
  });

  test('an answer cut inside the key leaves with a piece of it, not the whole', async () => {
    const detail = await detailOf(cutInsideKey);
    expect(detail).toHaveLength(DETAIL_CHARACTERS);
    expect(holdsPieceOf(detail, KEY)).toBe(true);
    expect(detail).not.toContain(KEY);
  });
});
