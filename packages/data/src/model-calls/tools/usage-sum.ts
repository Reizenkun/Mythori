import type { ErrorClass } from '../../model-layer/index.ts';
import type { AttemptUsage } from '../../queue/index.ts';
import type { CallRecord } from '../types/model-calls.ts';

/** The outcomes of a call whose answer came whole and could not be read as asked. */
const UNREADABLE_OUTCOMES: readonly string[] = [
  'invalid_json',
  'schema_violation',
] satisfies ErrorClass[];

/**
 * The sum of an attempt's calls, as the attempt's own record takes it. An attempt has one service
 * and one model there: those of the call added last. With no call it is empty: nothing was spent
 * that could be named.
 */
export function createUsageSum(): { add(record: CallRecord): void; total(): AttemptUsage } {
  const sum = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    calls: 0,
    unreadable: 0,
    repaired: 0,
  };
  let last: Pick<CallRecord, 'serviceId' | 'modelId'> | null = null;
  return {
    add: (record) => {
      sum.inputTokens += record.inputTokens;
      sum.cachedInputTokens += record.cachedInputTokens;
      sum.outputTokens += record.outputTokens;
      sum.costUsd += record.costUsd;
      sum.calls += 1;
      if (UNREADABLE_OUTCOMES.includes(record.outcome)) {
        sum.unreadable += 1;
      }
      if (record.repaired) {
        sum.repaired += 1;
      }
      last = { serviceId: record.serviceId, modelId: record.modelId };
    },
    total: () => (last === null ? {} : { ...last, ...sum }),
  };
}
