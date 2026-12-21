import type { ResolvedModel } from '../../model-choices/index.ts';
import type { CallUsage } from '../../model-layer/index.ts';
import type { CallFacts, CallRecord, CallTokens } from '../types/model-calls.ts';
import { loggedText } from './logged-text.ts';

/** The longest answer a row keeps. */
export const RESPONSE_MAX_CHARACTERS = 400_000;
/** The longest detail of a failure a row keeps. */
export const DETAIL_MAX_CHARACTERS = 2_000;

/** The outcome of a call whose answer was read. */
export const OUTCOME_OK = 'ok';
/** The outcome of a call its own caller stopped. */
export const OUTCOME_ABORTED = 'aborted';

/** The largest number an integer column of PostgreSQL holds. */
const INTEGER_COLUMN_MAX = 2_147_483_647;
/** The number of tokens a model's prices are given for. */
const TOKENS_PER_PRICE = 1_000_000;

/**
 * A count as its column keeps it. A service that gives no count, or gives one the column would
 * refuse, is counted as 0: the row of the call is worth more than its count.
 */
export function tokenCount(value: unknown): number {
  const isWhole = typeof value === 'number' && Number.isInteger(value);
  if (!isWhole || value < 0 || value > INTEGER_COLUMN_MAX) {
    return 0;
  }
  return value;
}

function isPrice(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * What the tokens cost at the model's prices, in USD: 0 when a price is unknown or is no price.
 * Tokens from the prompt cache cost the input price when the model has no price of their own.
 */
export function costUsd(tokens: CallTokens, pricing: ResolvedModel['pricing']): number {
  if (pricing === null) {
    return 0;
  }
  const cachedPrice = pricing.cacheRead ?? pricing.input;
  if (!isPrice(pricing.input) || !isPrice(cachedPrice) || !isPrice(pricing.output)) {
    return 0;
  }
  const inputCost = (tokens.inputTokens - tokens.cachedInputTokens) * pricing.input;
  const cachedCost = tokens.cachedInputTokens * cachedPrice;
  const outputCost = tokens.outputTokens * pricing.output;
  const cost = (inputCost + cachedCost + outputCost) / TOKENS_PER_PRICE;
  return Number.isFinite(cost) ? cost : 0;
}

/** The call's counts as its row stores them: the cached tokens are a part of the input. */
function tokensOf(usage: CallUsage): CallTokens {
  const inputTokens = tokenCount(usage.inputTokens);
  return {
    inputTokens,
    cachedInputTokens: Math.min(tokenCount(usage.cachedInputTokens), inputTokens),
    outputTokens: tokenCount(usage.outputTokens),
  };
}

function textOf(text: string | undefined, maxCharacters: number): string | null {
  return text === undefined ? null : loggedText(text, maxCharacters);
}

/** The texts the row keeps: of a call that was read as asked, and of one that was stopped, none. */
function textsOf(facts: CallFacts): Pick<CallRecord, 'response' | 'errorDetail'> {
  if (facts.outcome === OUTCOME_ABORTED) {
    return { response: null, errorDetail: null };
  }
  const response = textOf(facts.raw, RESPONSE_MAX_CHARACTERS);
  if (facts.outcome === OUTCOME_OK) {
    return { response: facts.isRepaired ? response : null, errorDetail: null };
  }
  return { response, errorDetail: textOf(facts.detail, DETAIL_MAX_CHARACTERS) };
}

/** The call's row of the log. Its cost is of the counts as stored, so the row agrees with itself. */
export function callRow(facts: CallFacts): CallRecord {
  const tokens = tokensOf(facts.usage);
  return {
    attemptId: facts.attemptId,
    seq: facts.seq,
    field: facts.field,
    serviceId: facts.model.serviceId,
    modelId: facts.model.modelId,
    outcome: facts.outcome,
    repaired: facts.isRepaired,
    ...tokens,
    // An integer column like the counts, with the same bounds.
    ms: tokenCount(facts.usage.ms),
    costUsd: costUsd(tokens, facts.model.pricing),
    ...textsOf(facts),
  };
}
