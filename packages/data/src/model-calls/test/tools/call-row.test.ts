import { randomUUIDv7 } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import type { CallUsage, ErrorClass } from '../../../model-layer/index.ts';
import {
  callRow,
  costUsd,
  DETAIL_MAX_CHARACTERS,
  detailWithWords,
  OUTCOME_ABORTED,
  OUTCOME_OK,
  RESPONSE_MAX_CHARACTERS,
  spentOf,
  tokenCount,
} from '../../tools/call-row.ts';
import { CUT_MARK } from '../../tools/logged-text.ts';
import type { CallFacts, CallOutcome } from '../../types/model-calls.ts';

/** The largest number the columns of the counts hold. */
const COLUMN_MAX = 2_147_483_647;
const PRICING = { input: 3, output: 15, cacheRead: 0.5 };
const ANSWER = '{"lines": [';
const DETAIL = 'the answer is not JSON';
const BODY = '{"error":{"message":"The workers are resting."}}';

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

const READ = { outcome: OUTCOME_OK, isRepaired: false } as const;
const REPAIRED = { outcome: OUTCOME_OK, isRepaired: true } as const;

type End = typeof READ | typeof REPAIRED | { outcome: Exclude<CallOutcome, 'ok'> };
type Details = Partial<Pick<CallFacts, 'model' | 'usage' | 'raw' | 'errorBody' | 'detail'>>;

/** A call with the answer and a detail given: the row decides what it keeps. */
function someFacts(end: End = READ, details: Details = {}): CallFacts {
  const call = { attemptId: randomUUIDv7(), seq: 1, field: 'junior', generation: 3 } as const;
  return {
    ...call,
    model: { serviceId: randomUUIDv7(), modelId: 'vendor/model-a', pricing: PRICING },
    usage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200, ms: 1500 },
    raw: ANSWER,
    detail: DETAIL,
    ...details,
    ...end,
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

  test('is 0 for a model that costs nothing', () => {
    expect(costUsd(cached, { input: 0, output: 0, cacheRead: 0 })).toBe(0);
  });

  test.each([
    ['a model whose prices are unknown', null],
    ['an input price that is NaN', { ...PRICING, input: Number.NaN }],
    ['an output price that is NaN', { ...PRICING, output: Number.NaN }],
    ['a cache price that is NaN', { ...PRICING, cacheRead: Number.NaN }],
    ['a negative input price', { ...PRICING, input: -3 }],
    ['a negative output price', { ...PRICING, output: -15 }],
    ['a negative cache price', { ...PRICING, cacheRead: -0.5 }],
    ['prices whose sum is no finite number', { ...PRICING, input: Number.MAX_VALUE }],
  ])('is unknown for %s', (_name, pricing) => {
    expect(costUsd(cached, pricing)).toBeUndefined();
  });
});

describe('what a call spent', () => {
  const counts = { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200 };
  const usage = { ...counts, ms: 1 };
  const NOT_COUNTS = [undefined, -1, 1.5, Number.NaN, COLUMN_MAX + 1, '5'];

  test('is its counts and its cost when every count is known', () => {
    expect(spentOf(usage, PRICING)).toStrictEqual({ ...counts, costUsd: 0.005 });
  });

  test.each(NOT_COUNTS)('with an input of %s is the output alone', (value) => {
    const given = { ...usage, inputTokens: value } as CallUsage;
    expect(spentOf(given, PRICING)).toStrictEqual({ outputTokens: 200 });
  });

  test.each(NOT_COUNTS)('with a cached input of %s has none, and costs as if none', (value) => {
    const given = { ...usage, cachedInputTokens: value } as CallUsage;
    const known = { inputTokens: 1000, outputTokens: 200, costUsd: 0.006 };
    expect(spentOf(given, PRICING)).toStrictEqual(known);
  });

  test.each(NOT_COUNTS)('with an output of %s has no output and no cost', (value) => {
    const given = { ...usage, outputTokens: value } as CallUsage;
    const known = { inputTokens: 1000, cachedInputTokens: 400 };
    expect(spentOf(given, PRICING)).toStrictEqual(known);
  });

  test('leaves out a cached count that comes with no input', () => {
    expect(spentOf({ cachedInputTokens: 9, ms: 1 }, PRICING)).toStrictEqual({});
  });

  test('holds no more cached input than there was input, and its cost by that', () => {
    const given = { inputTokens: 5, cachedInputTokens: 9, outputTokens: 0, ms: 1 };
    const pricing = { input: 1_000_000, output: 0, cacheRead: 500_000 };
    expect(spentOf(given, pricing)).toStrictEqual({
      inputTokens: 5,
      cachedInputTokens: 5,
      outputTokens: 0,
      costUsd: 2.5,
    });
  });

  test.each([
    ['prices that are unknown', null],
    ['an input price that is NaN', { ...PRICING, input: Number.NaN }],
    ['a negative output price', { ...PRICING, output: -15 }],
  ])('is its counts alone for %s', (_name, pricing) => {
    expect(spentOf(usage, pricing)).toStrictEqual(counts);
  });

  test.each([-1, Number.NaN])(
    'has no cost for a cache price of %s it does not use',
    (cacheRead) => {
      const uncached = { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 200 };
      const pricing = { ...PRICING, cacheRead };
      expect(spentOf({ ...uncached, ms: 1 }, pricing)).toStrictEqual(uncached);
    },
  );

  test('costs 0 for a model that costs nothing', () => {
    const pricing = { input: 0, output: 0, cacheRead: 0 };
    expect(spentOf(usage, pricing)).toStrictEqual({ ...counts, costUsd: 0 });
  });

  const NONE = { ms: 1 };
  const NO_INPUT = { cachedInputTokens: 400, outputTokens: 200, ms: 1 };
  const NO_OUTPUT = { inputTokens: 1000, cachedInputTokens: 400, ms: 1 };
  const INPUT = { inputTokens: 1000, cachedInputTokens: 400 };
  const OUTPUT = { outputTokens: 200 };
  const FREE = { input: 0, output: 0, cacheRead: 0 };

  test.each([
    ['a free model gave no count', FREE, NONE, { costUsd: 0 }],
    [
      'a free model has no cache price and gave no count',
      { ...FREE, cacheRead: null },
      NONE,
      { costUsd: 0 },
    ],
    ['a free model gave no input', FREE, NO_INPUT, { ...OUTPUT, costUsd: 0 }],
    ['a free model gave no output', FREE, NO_OUTPUT, { ...INPUT, costUsd: 0 }],
    [
      'only the output costs, and no input was given',
      { ...FREE, output: 15 },
      NO_INPUT,
      { ...OUTPUT, costUsd: 0.003 },
    ],
    [
      'only the input costs, and no output was given',
      { ...PRICING, output: 0 },
      NO_OUTPUT,
      { ...INPUT, costUsd: 0.002 },
    ],
  ])('has a known cost when %s', (_name, pricing, given, known) => {
    expect(spentOf(given, pricing)).toStrictEqual(known);
  });

  test.each([
    ['the missing output costs', { ...FREE, output: 15 }, NO_OUTPUT, INPUT],
    ['the cached part of the missing input costs', { ...FREE, cacheRead: 0.5 }, NO_INPUT, OUTPUT],
    [
      'the missing input costs and its cached part is free',
      { ...FREE, input: 3 },
      NO_INPUT,
      OUTPUT,
    ],
    [
      'the input is missing and the output price is NaN',
      { ...FREE, output: Number.NaN },
      NO_INPUT,
      OUTPUT,
    ],
    ['the price of the missing output is NaN', { ...FREE, output: Number.NaN }, NO_OUTPUT, INPUT],
    ['the price of the missing output is negative', { ...FREE, output: -1 }, NO_OUTPUT, INPUT],
    [
      'the cache price of the missing input is NaN',
      { ...FREE, cacheRead: Number.NaN },
      NO_INPUT,
      OUTPUT,
    ],
    ['the price of the missing input is NaN', { ...FREE, input: Number.NaN }, NO_INPUT, OUTPUT],
    ['no count is given and the prices are unknown', null, NONE, {}],
  ])('has no known cost when %s', (_name, pricing, given, known) => {
    expect(spentOf(given, pricing)).toStrictEqual(known);
  });
});

describe("a failure's detail with the service's words", () => {
  test.each([
    ['both, on a line each', DETAIL, BODY, `${DETAIL}\n${BODY}`],
    ['the detail alone', DETAIL, undefined, DETAIL],
    ['the words alone', undefined, BODY, BODY],
    ['nothing when neither is given', undefined, undefined, undefined],
    ['the words after an empty detail', '', BODY, BODY],
    ['the detail before empty words', DETAIL, '', DETAIL],
  ])('is %s', (_name, detail, words, joined) => {
    expect(detailWithWords(detail, words)).toBe(joined);
  });
});

describe("a call's row", () => {
  test('of a call that was read holds its counts and its cost, and neither text', () => {
    const facts = someFacts();
    expect(callRow(facts)).toEqual({
      attemptId: facts.attemptId,
      seq: 1,
      field: 'junior',
      generation: 3,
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
    expect(callRow(someFacts(REPAIRED))).toMatchObject({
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
    const nothing = { raw: undefined, detail: undefined };
    const facts = someFacts({ outcome: 'transient' }, nothing);
    expect(callRow(facts)).toMatchObject({ response: null, errorDetail: null });
  });

  test.each(ERROR_CLASSES)(
    "of a call that failed as %s after some text keeps the service's words after the detail",
    (outcome) => {
      expect(callRow(someFacts({ outcome }, { errorBody: BODY }))).toMatchObject({
        response: ANSWER,
        errorDetail: `${DETAIL}\n${BODY}`,
      });
    },
  );

  test.each([
    ['no text', undefined],
    ['an empty text', ''],
  ])(
    "of a failed call with %s keeps the service's words in its place, and not twice",
    (_name, raw) => {
      const facts = someFacts({ outcome: 'transient' }, { raw, errorBody: BODY });
      expect(callRow(facts)).toMatchObject({ response: BODY, errorDetail: DETAIL });
    },
  );

  test.each([
    ['no detail', undefined],
    ['an empty detail', ''],
  ])("of a failed call with %s has the service's words alone there", (_name, detail) => {
    const facts = someFacts({ outcome: 'transient' }, { errorBody: BODY, detail });
    expect(callRow(facts)).toMatchObject({ response: ANSWER, errorDetail: BODY });
  });

  test('of a failed call with empty words of the service has the detail alone', () => {
    const facts = someFacts({ outcome: 'transient' }, { errorBody: '' });
    expect(callRow(facts)).toMatchObject({ response: ANSWER, errorDetail: DETAIL });
  });

  test('of a call that was stopped keeps neither text, whatever is given', () => {
    const facts = someFacts({ outcome: OUTCOME_ABORTED }, { errorBody: BODY });
    expect(callRow(facts)).toMatchObject({
      outcome: 'aborted',
      response: null,
      errorDetail: null,
    });
  });

  test("of a call that was read or repaired keeps nothing of the service's words", () => {
    expect(callRow(someFacts(REPAIRED, { errorBody: BODY }))).toMatchObject({
      response: ANSWER,
      errorDetail: null,
    });
    expect(callRow(someFacts(READ, { errorBody: BODY }))).toMatchObject({
      response: null,
      errorDetail: null,
    });
  });

  test('counts no more cached input than there was input, and its cost by that', () => {
    const usage = { inputTokens: 5, cachedInputTokens: 9, outputTokens: 0, ms: 1 };
    const pricing = { input: 1_000_000, output: 0, cacheRead: 500_000 };
    const model = { serviceId: randomUUIDv7(), modelId: 'model-a', pricing };
    expect(callRow(someFacts(READ, { usage, model }))).toMatchObject({
      inputTokens: 5,
      cachedInputTokens: 5,
      costUsd: 2.5,
    });
  });

  test('of a call with no counts holds zeros', () => {
    expect(callRow(someFacts(READ, { usage: { ms: 7 } }))).toMatchObject({
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      ms: 7,
      costUsd: 0,
    });
  });

  test('of a call whose duration the column would refuse holds 0 for it', () => {
    expect(callRow(someFacts(READ, { usage: { ms: -1 } })).ms).toBe(0);
  });

  test('cuts an answer and a detail that are too long, each at its own limit', () => {
    const { response, errorDetail } = callRow(
      someFacts(
        { outcome: 'invalid_json' },
        {
          raw: 'x'.repeat(RESPONSE_MAX_CHARACTERS + 1),
          detail: 'y'.repeat(DETAIL_MAX_CHARACTERS + 1),
        },
      ),
    );
    expect(response).toHaveLength(RESPONSE_MAX_CHARACTERS);
    expect(response?.endsWith(`x${CUT_MARK}`)).toBe(true);
    expect(errorDetail).toHaveLength(DETAIL_MAX_CHARACTERS);
    expect(errorDetail?.endsWith(`y${CUT_MARK}`)).toBe(true);
  });

  test("cuts the detail and the service's words after it as one text", () => {
    const facts = someFacts({ outcome: 'transient' }, { errorBody: 'y'.repeat(20_000) });
    const { response, errorDetail } = callRow(facts);
    expect(response).toBe(ANSWER);
    expect(errorDetail).toHaveLength(DETAIL_MAX_CHARACTERS);
    expect(errorDetail?.startsWith(`${DETAIL}\ny`)).toBe(true);
    expect(errorDetail?.endsWith(`y${CUT_MARK}`)).toBe(true);
  });

  test("holds no null character and no lone half of a pair of the service's words", () => {
    const facts = someFacts({ outcome: 'transient' }, { errorBody: 'c\u0000d\uD83D' });
    expect(callRow(facts)).toMatchObject({ errorDetail: `${DETAIL}\nc\uFFFDd\uFFFD` });
  });

  test('holds no null character of an answer or a detail', () => {
    const texts = { raw: 'a\u0000b', detail: 'c\u0000d' };
    const facts = someFacts({ outcome: 'transient' }, texts);
    expect(callRow(facts)).toMatchObject({ response: 'a\uFFFDb', errorDetail: 'c\uFFFDd' });
  });

  test('is repaired only of a call that was read, whatever its facts were made from', () => {
    const { attemptId, seq, field, generation, model, usage } = someFacts();
    const call = { attemptId, seq, field, generation, model, usage };
    const repaired = { ...call, ...REPAIRED };
    // @ts-expect-error a failed call was not repaired
    const literal: CallFacts = { ...call, outcome: 'transient', isRepaired: true };
    // @ts-expect-error a failed call keeps nothing of the repaired one it was made from
    const spread: CallFacts = { ...repaired, outcome: 'transient' as const };
    for (const facts of [literal, spread]) {
      expect(callRow(facts).repaired).toBe(false);
    }
  });

  test('is made of an outcome a call can have, and of no other word', () => {
    // @ts-expect-error this word names no end of a call
    const unnamed: CallFacts['outcome'] = 'no such outcome';
    expect([OUTCOME_OK, OUTCOME_ABORTED, ...ERROR_CLASSES]).not.toContain(unnamed);
  });
});
