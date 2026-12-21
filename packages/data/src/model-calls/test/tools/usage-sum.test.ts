import { randomUUIDv7 } from 'node:crypto';
import { expect, test } from 'vitest';
import { OUTCOME_ABORTED, OUTCOME_OK } from '../../tools/call-row.ts';
import { createUsageSum } from '../../tools/usage-sum.ts';
import type { CallRecord } from '../../types/model-calls.ts';

/** A call that was read and spent nothing, until told. */
function aRecord(fields: Partial<CallRecord> = {}): CallRecord {
  return {
    attemptId: randomUUIDv7(),
    seq: 1,
    field: 'junior',
    serviceId: randomUUIDv7(),
    modelId: 'model-a',
    outcome: OUTCOME_OK,
    repaired: false,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    ms: 1,
    costUsd: 0,
    response: null,
    errorDetail: null,
    ...fields,
  };
}

/** The sum of one call for each outcome. */
function sumOfOutcomes(outcomes: readonly string[]) {
  const sum = createUsageSum();
  for (const outcome of outcomes) {
    sum.add(aRecord({ outcome }));
  }
  return sum.total();
}

test('with no call the sum is empty', () => {
  expect(createUsageSum().total()).toEqual({});
});

test('a failed call adds what it spent, as a read one does', () => {
  const sum = createUsageSum();
  const read = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20, costUsd: 0.5 };
  const failed = { inputTokens: 7, cachedInputTokens: 2, outputTokens: 3, costUsd: 0.25 };
  sum.add(aRecord(read));
  sum.add(aRecord({ ...failed, outcome: 'truncated' }));
  expect(sum.total()).toMatchObject({
    inputTokens: 107,
    cachedInputTokens: 42,
    outputTokens: 23,
    costUsd: 0.75,
    calls: 2,
  });
});

test('every call is counted, whatever became of it', () => {
  expect(sumOfOutcomes([OUTCOME_OK, 'transient', OUTCOME_ABORTED]).calls).toBe(3);
});

test('an answer that was not JSON or had another shape counts as unreadable', () => {
  expect(sumOfOutcomes(['invalid_json', 'schema_violation']).unreadable).toBe(2);
});

test('no other end of a call counts as unreadable', () => {
  const outcomes = [
    OUTCOME_OK,
    OUTCOME_ABORTED,
    'refusal',
    'truncated',
    'validation',
    'rate_limit',
    'transient',
    'fatal_config',
    'timeout',
  ];
  expect(sumOfOutcomes(outcomes)).toMatchObject({ calls: 9, unreadable: 0, repaired: 0 });
});

test('a repaired call counts as repaired and not as unreadable', () => {
  const sum = createUsageSum();
  sum.add(aRecord({ repaired: true }));
  sum.add(aRecord());
  expect(sum.total()).toMatchObject({ calls: 2, unreadable: 0, repaired: 1 });
});

test('the service and the model are those of the call added last', () => {
  const sum = createUsageSum();
  const last = { serviceId: randomUUIDv7(), modelId: 'model-b' };
  sum.add(aRecord());
  sum.add(aRecord(last));
  expect(sum.total()).toMatchObject(last);
});
