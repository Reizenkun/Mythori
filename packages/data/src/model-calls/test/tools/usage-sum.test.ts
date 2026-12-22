import { randomUUIDv7 } from 'node:crypto';
import { expect, test } from 'vitest';
import { OUTCOME_ABORTED, OUTCOME_OK } from '../../tools/call-row.ts';
import { createUsageSum } from '../../tools/usage-sum.ts';
import type { CallFacts, CallOutcome } from '../../types/model-calls.ts';

/** The largest number the columns of the counts hold. */
const COLUMN_MAX = 2_147_483_647;
const PRICING = { input: 1_000_000, output: 2_000_000, cacheRead: 500_000 };
const MODEL = { serviceId: randomUUIDv7(), modelId: 'model-a', pricing: PRICING };
/** Of a model at PRICING: 6 input at 1, 4 cached at 0.5 and 3 output at 2, 14 in all. */
const COUNTS = { inputTokens: 10, cachedInputTokens: 4, outputTokens: 3, ms: 1 };
const COUNTS_COST = 14;

const READ = { outcome: OUTCOME_OK, isRepaired: false } as const;
const REPAIRED = { outcome: OUTCOME_OK, isRepaired: true } as const;

type End = typeof READ | typeof REPAIRED | { outcome: Exclude<CallOutcome, 'ok'> };

/** A call with known counts and prices that was read, until told. */
function aCall(
  fields: Partial<Pick<CallFacts, 'model' | 'usage'>> = {},
  end: End = READ,
): CallFacts {
  const call = { attemptId: randomUUIDv7(), seq: 1, field: 'junior', generation: 0 } as const;
  return { ...call, model: MODEL, usage: COUNTS, ...fields, ...end };
}

function sumOf(calls: readonly CallFacts[]) {
  const sum = createUsageSum();
  for (const call of calls) {
    sum.add(call);
  }
  return sum.total();
}

/** One failed or stopped call for each outcome. */
function callsEndedBy(outcomes: readonly Exclude<CallOutcome, 'ok'>[]): CallFacts[] {
  return outcomes.map((outcome) => aCall({}, { outcome }));
}

test('with no call the sum is empty', () => {
  expect(createUsageSum().total()).toStrictEqual({});
});

test('a failed call adds what it spent, as a read one does', () => {
  const failedUsage = { inputTokens: 7, cachedInputTokens: 2, outputTokens: 1, ms: 1 };
  const failed = aCall({ usage: failedUsage }, { outcome: 'truncated' });
  expect(sumOf([aCall(), failed])).toMatchObject({
    inputTokens: 17,
    cachedInputTokens: 6,
    outputTokens: 4,
    // The failed one: 5 input at 1, 2 cached at 0.5 and 1 output at 2.
    costUsd: COUNTS_COST + 8,
    calls: 2,
  });
});

test('every call is counted, whatever became of it', () => {
  const others = callsEndedBy(['transient', OUTCOME_ABORTED]);
  expect(sumOf([aCall(), ...others]).calls).toBe(3);
});

test('an answer that was not JSON or had another shape counts as unreadable', () => {
  expect(sumOf(callsEndedBy(['invalid_json', 'schema_violation'])).unreadable).toBe(2);
});

test('no other end of a call counts as unreadable', () => {
  const others = callsEndedBy([
    OUTCOME_ABORTED,
    'refusal',
    'truncated',
    'validation',
    'rate_limit',
    'transient',
    'fatal_config',
    'timeout',
  ]);
  expect(sumOf([aCall(), ...others])).toMatchObject({ calls: 9, unreadable: 0, repaired: 0 });
});

test('a repaired call counts as repaired and not as unreadable', () => {
  const total = sumOf([aCall({}, REPAIRED), aCall()]);
  expect(total).toMatchObject({ calls: 2, unreadable: 0, repaired: 1 });
});

test('the service and the model are those of the call added last', () => {
  const last = { serviceId: randomUUIDv7(), modelId: 'model-b' };
  const total = sumOf([aCall(), aCall({ model: { ...last, pricing: PRICING } })]);
  expect(total).toMatchObject(last);
});

test('a sum of tokens stops at what its column holds', () => {
  const usage = {
    inputTokens: COLUMN_MAX,
    cachedInputTokens: COLUMN_MAX,
    outputTokens: COLUMN_MAX,
    ms: 1,
  };
  expect(sumOf([aCall({ usage }), aCall({ usage })])).toMatchObject({
    inputTokens: COLUMN_MAX,
    cachedInputTokens: COLUMN_MAX,
    outputTokens: COLUMN_MAX,
    calls: 2,
  });
});

test('the cost is left out for a model whose prices are unknown', () => {
  const model = { ...MODEL, pricing: null };
  expect(sumOf([aCall({ model })])).toStrictEqual({
    serviceId: MODEL.serviceId,
    modelId: MODEL.modelId,
    inputTokens: 10,
    cachedInputTokens: 4,
    outputTokens: 3,
    calls: 1,
    unreadable: 0,
    repaired: 0,
  });
});

test('the counts and the cost are left out when the service gave no count', () => {
  expect(sumOf([aCall({ usage: { ms: 1 } })])).toStrictEqual({
    serviceId: MODEL.serviceId,
    modelId: MODEL.modelId,
    calls: 1,
    unreadable: 0,
    repaired: 0,
  });
});

test('a model that costs nothing has a known cost when the service gave no count', () => {
  const model = { ...MODEL, pricing: { input: 0, output: 0, cacheRead: 0 } };
  expect(sumOf([aCall({ model, usage: { ms: 1 } })])).toStrictEqual({
    serviceId: MODEL.serviceId,
    modelId: MODEL.modelId,
    costUsd: 0,
    calls: 1,
    unreadable: 0,
    repaired: 0,
  });
});

const KNOWN_CALL = aCall();
const UNKNOWN_CALL = aCall({ model: { ...MODEL, pricing: null }, usage: { ms: 1 } });

test.each([
  ['after', [KNOWN_CALL, UNKNOWN_CALL]],
  ['before', [UNKNOWN_CALL, KNOWN_CALL]],
])('a call of which nothing is known, %s one that is known, leaves its sums', (_when, calls) => {
  expect(sumOf(calls)).toMatchObject({
    inputTokens: 10,
    cachedInputTokens: 4,
    outputTokens: 3,
    costUsd: COUNTS_COST,
    calls: 2,
  });
});

test('a model that costs nothing has a known cost of 0', () => {
  const model = { ...MODEL, pricing: { input: 0, output: 0, cacheRead: 0 } };
  expect(sumOf([aCall({ model })])).toHaveProperty('costUsd', 0);
});

test('the cached count alone is left out when the service gave the other two', () => {
  const usage = { inputTokens: 10, outputTokens: 3, ms: 1 };
  expect(sumOf([aCall({ usage })])).toStrictEqual({
    serviceId: MODEL.serviceId,
    modelId: MODEL.modelId,
    inputTokens: 10,
    outputTokens: 3,
    // 10 input at 1 and 3 output at 2.
    costUsd: 16,
    calls: 1,
    unreadable: 0,
    repaired: 0,
  });
});

test('counts of 0 are known', () => {
  const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, ms: 1 };
  expect(sumOf([aCall({ usage })])).toStrictEqual({
    serviceId: MODEL.serviceId,
    modelId: MODEL.modelId,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    calls: 1,
    unreadable: 0,
    repaired: 0,
  });
});

test('a cached count only the second call has is the sum of it', () => {
  const uncounted = { inputTokens: 10, outputTokens: 3, ms: 1 };
  const total = sumOf([aCall({ usage: uncounted }), aCall()]);
  expect(total).toMatchObject({ inputTokens: 20, cachedInputTokens: 4, outputTokens: 6, calls: 2 });
});
