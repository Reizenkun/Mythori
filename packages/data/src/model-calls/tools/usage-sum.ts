import type { AttemptUsage } from '../../queue/index.ts';
import type { CallFacts, CallOutcome, CallSpent } from '../types/model-calls.ts';
import { INTEGER_COLUMN_MAX, OUTCOME_OK, spentOf } from './call-row.ts';

/** The outcomes of a call whose answer came whole and could not be read as asked. */
export const UNREADABLE_OUTCOMES: readonly CallOutcome[] = ['invalid_json', 'schema_violation'];

const TOKEN_FIELDS = ['inputTokens', 'cachedInputTokens', 'outputTokens'] as const;
const SPENT_FIELDS = [...TOKEN_FIELDS, 'costUsd'] as const;

/**
 * The sum of an attempt's calls, as the attempt's own record takes it. An attempt has one service
 * and one model there: those of the call added last. With no call it is empty: nothing was spent
 * that could be named. What no call of the attempt knew is left out, so that the record says it
 * is unknown and not that it was 0.
 */
export function createUsageSum(): { add(facts: CallFacts): void; total(): AttemptUsage } {
  const counted = { calls: 0, unreadable: 0, repaired: 0 };
  // A field is here once a call has known it.
  const spentInAll: CallSpent = {};
  let last: Pick<CallFacts['model'], 'serviceId' | 'modelId'> | null = null;
  return {
    add: (facts) => {
      const spent = spentOf(facts.usage, facts.model.pricing);
      for (const field of SPENT_FIELDS) {
        const value = spent[field];
        if (value !== undefined) {
          spentInAll[field] = (spentInAll[field] ?? 0) + value;
        }
      }
      counted.calls += 1;
      if (UNREADABLE_OUTCOMES.includes(facts.outcome)) {
        counted.unreadable += 1;
      }
      if (facts.outcome === OUTCOME_OK && facts.isRepaired) {
        counted.repaired += 1;
      }
      last = { serviceId: facts.model.serviceId, modelId: facts.model.modelId };
    },
    total: () => (last === null ? {} : { ...last, ...counted, ...recordable(spentInAll) }),
  };
}

/**
 * The sums as the attempt's record takes them. Each call's count fits its column and their sum
 * may not: the database would refuse the write that ends the attempt.
 */
function recordable(spentInAll: CallSpent): CallSpent {
  const kept = { ...spentInAll };
  for (const field of TOKEN_FIELDS) {
    const sum = kept[field];
    if (sum !== undefined) {
      kept[field] = Math.min(sum, INTEGER_COLUMN_MAX);
    }
  }
  return kept;
}
