import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import type { ErrorClass } from '../../../model-layer/index.ts';
import {
  callRow,
  costUsd,
  DETAIL_MAX_CHARACTERS,
  OUTCOME_ABORTED,
  OUTCOME_OK,
  RESPONSE_MAX_CHARACTERS,
  tokenCount,
} from '../../tools/call-row.ts';
import { CUT_MARK } from '../../tools/logged-text.ts';
import type { CallFacts } from '../../types/model-calls.ts';

/** The largest number the columns of the counts hold. */
const COLUMN_MAX = 2_147_483_647;
const PRICING = { input: 3, output: 15, cacheRead: 0.5 };
const ANSWER = '{"lines": [';
const DETAIL = 'the answer is not JSON';

const ERROR_CLASSES = [
  'refusal',
  'truncated',
  'invalid_json',
  'schema_violation',
  'validation',
  'rate_limit',
  'transient',
  'fatal_config',
  'timeout',
] as const satisfies readonly ErrorClass[];

/** A call that was read, with the answer and a detail given: the row decides what it keeps. */
function someFacts(fields: Partial<CallFacts> = {}): CallFacts {
  return {
    attemptId: randomUUIDv7(),
    seq: 1,
    field: 'junior',
    model: { serviceId: randomUUIDv7(), modelId: 'vendor/model-a', pricing: PRICING },
    outcome: OUTCOME_OK,
    isRepaired: false,
    usage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200, ms: 1500 },
    raw: ANSWER,
    detail: DETAIL,
    ...fields,
  };
}

describe('a count of tokens', () => {
  test.each([0, 5, COLUMN_MAX])('%s is kept', (value) => {
    expect(tokenCount(value)).toBe(value);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['a number over what the column holds', COLUMN_MAX + 1],
    ['a number below zero', -1],
    ['a fraction', 1.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a number written as text', '5'],
  ])('%s is counted as 0', (_name, value) => {
    expect(tokenCount(value)).toBe(0);
  });
});

describe('the cost of a call', () => {
  const uncached = { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 200 };
  const cached = { ...uncached, cachedInputTokens: 400 };

  test("is its tokens at the model's prices for a million", () => {
    // 1,000 at 3 and 200 at 15.
    expect(costUsd(uncached, PRICING)).toBe(0.006);
  });

  test('counts the cached input at the price of the cache', () => {
    // 600 at 3, 400 at 0.5 and 200 at 15.
    expect(costUsd(cached, PRICING)).toBe(0.005);
  });

  test('counts the cached input at the input price when the cache has none', () => {
    expect(costUsd(cached, { ...PRICING, cacheRead: null })).toBe(0.006);
  });

  test.each([
    ['a model that costs nothing', { input: 0, output: 0, cacheRead: 0 }],
    ['a model whose prices are unknown', null],
    ['an input price that is NaN', { ...PRICING, input: Number.NaN }],
    ['an output price that is NaN', { ...PRICING, output: Number.NaN }],
    ['a cache price that is NaN', { ...PRICING, cacheRead: Number.NaN }],
    ['a negative input price', { ...PRICING, input: -3 }],
    ['a negative output price', { ...PRICING, output: -15 }],
    ['a negative cache price', { ...PRICING, cacheRead: -0.5 }],
    ['prices whose sum is no finite number', { ...PRICING, input: Number.MAX_VALUE }],
  ])('is 0 for %s', (_name, pricing) => {
    expect(costUsd(cached, pricing)).toBe(0);
  });
});

describe("a call's row", () => {
  test('of a call that was read holds its counts and its cost, and neither text', () => {
    const facts = someFacts();
    expect(callRow(facts)).toEqual({
      attemptId: facts.attemptId,
      seq: 1,
      field: 'junior',
      serviceId: facts.model.serviceId,
      modelId: 'vendor/model-a',
      outcome: 'ok',
      repaired: false,
      inputTokens: 1000,
      cachedInputTokens: 400,
      outputTokens: 200,
      ms: 1500,
      costUsd: 0.005,
      response: null,
      errorDetail: null,
    });
  });

  test('of a repaired call keeps the answer and no detail', () => {
    expect(callRow(someFacts({ isRepaired: true }))).toMatchObject({
      outcome: 'ok',
      repaired: true,
      response: ANSWER,
      errorDetail: null,
    });
  });

  test.each(ERROR_CLASSES)('of a call that failed as %s keeps both texts', (outcome) => {
    expect(callRow(someFacts({ outcome }))).toMatchObject({
      outcome,
      repaired: false,
      response: ANSWER,
      errorDetail: DETAIL,
    });
  });

  test('of a failed call with no answer and no detail has neither text', () => {
    const facts = someFacts({ outcome: 'transient', raw: undefined, detail: undefined });
    expect(callRow(facts)).toMatchObject({ response: null, errorDetail: null });
  });

  test('of a call that was stopped keeps neither text, whatever is given', () => {
    expect(callRow(someFacts({ outcome: OUTCOME_ABORTED }))).toMatchObject({
      outcome: 'aborted',
      response: null,
      errorDetail: null,
    });
  });

  test('counts no more cached input than there was input, and its cost by that', () => {
    const usage = { inputTokens: 5, cachedInputTokens: 9, outputTokens: 0, ms: 1 };
    const pricing = { input: 1_000_000, output: 0, cacheRead: 500_000 };
    const model = { serviceId: randomUUIDv7(), modelId: 'model-a', pricing };
    expect(callRow(someFacts({ usage, model }))).toMatchObject({
      inputTokens: 5,
      cachedInputTokens: 5,
      costUsd: 2.5,
    });
  });

  test('of a call with no counts holds zeros', () => {
    expect(callRow(someFacts({ usage: { ms: 7 } }))).toMatchObject({
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      ms: 7,
      costUsd: 0,
    });
  });

  test('of a call whose duration the column would refuse holds 0 for it', () => {
    expect(callRow(someFacts({ usage: { ms: -1 } })).ms).toBe(0);
  });

  test('cuts an answer and a detail that are too long, each at its own limit', () => {
    const { response, errorDetail } = callRow(
      someFacts({
        outcome: 'invalid_json',
        raw: 'x'.repeat(RESPONSE_MAX_CHARACTERS + 1),
        detail: 'y'.repeat(DETAIL_MAX_CHARACTERS + 1),
      }),
    );
    expect(response).toHaveLength(RESPONSE_MAX_CHARACTERS);
    expect(response?.endsWith(`x${CUT_MARK}`)).toBe(true);
    expect(errorDetail).toHaveLength(DETAIL_MAX_CHARACTERS);
    expect(errorDetail?.endsWith(`y${CUT_MARK}`)).toBe(true);
  });

  test('holds no null character of an answer or a detail', () => {
    const facts = someFacts({ outcome: 'transient', raw: 'a\u0000b', detail: 'c\u0000d' });
    expect(callRow(facts)).toMatchObject({ response: 'a\uFFFDb', errorDetail: 'c\uFFFDd' });
  });
});
