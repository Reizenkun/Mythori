import type { ResolvedModel } from '../../model-choices/index.ts';
import type { CallUsage } from '../../model-layer/index.ts';
import type { CallFacts, CallRecord, CallSpent, CallTokens } from '../types/model-calls.ts';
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
export const INTEGER_COLUMN_MAX = 2_147_483_647;
/** The number of tokens a model's prices are given for. */
const TOKENS_PER_PRICE = 1_000_000;

/** Whether the service gave a count, 0 included, that its column takes. */
function isKnownCount(value: unknown): value is number {
  const isWhole = typeof value === 'number' && Number.isInteger(value);
  return isWhole && value >= 0 && value <= INTEGER_COLUMN_MAX;
}

/**
 * A count as its column keeps it. A service that gives no count, or gives one the column would
 * refuse, is counted as 0: the row of the call is worth more than its count.
 */
export function tokenCount(value: unknown): number {
  return isKnownCount(value) ? value : 0;
}

function isPrice(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * What the tokens cost at the model's prices, in USD: undefined when a price is unknown or is no
 * price, also one these tokens would not use. A price of 0 is known: a free model costs 0. Tokens
 * from the prompt cache cost the input price when the model has no price of their own. A service
 * that charges more for writing its prompt cache than for input is counted at the input price,
 * because neither the usage nor the prices carry cache writes.
 */
export function costUsd(tokens: CallTokens, pricing: ResolvedModel['pricing']): number | undefined {
  if (pricing === null) {
    return undefined;
  }
  const cachedPrice = pricing.cacheRead ?? pricing.input;
  if (!isPrice(pricing.input) || !isPrice(cachedPrice) || !isPrice(pricing.output)) {
    return undefined;
  }
  const inputCost = (tokens.inputTokens - tokens.cachedInputTokens) * pricing.input;
  const cachedCost = tokens.cachedInputTokens * cachedPrice;
  const outputCost = tokens.outputTokens * pricing.output;
  const cost = (inputCost + cachedCost + outputCost) / TOKENS_PER_PRICE;
  return Number.isFinite(cost) ? cost : undefined;
}

/**
 * What the call spent, as far as it is known: an unknown field is left out, so that nothing takes
 * it for 0. The cached tokens are a part of the input, never more than it, and unknown without it.
 * A count the service did not give does not hide the cost when its price is 0, and a missing count
 * of the cached part, beside a known input, never does.
 */
export function spentOf(usage: CallUsage, pricing: ResolvedModel['pricing']): CallSpent {
  const spent: CallSpent = {};
  if (isKnownCount(usage.inputTokens)) {
    spent.inputTokens = usage.inputTokens;
  }
  if (isKnownCount(usage.outputTokens)) {
    spent.outputTokens = usage.outputTokens;
  }
  if (spent.inputTokens !== undefined && isKnownCount(usage.cachedInputTokens)) {
    spent.cachedInputTokens = Math.min(usage.cachedInputTokens, spent.inputTokens);
  }
  if (pricing === null) {
    return spent;
  }
  // With no input count the cached count is unknown too, so its price has to be 0 as well.
  const isInputFree = pricing.input === 0 && (pricing.cacheRead ?? pricing.input) === 0;
  const isInputHidden = spent.inputTokens === undefined && !isInputFree;
  const isOutputHidden = spent.outputTokens === undefined && pricing.output !== 0;
  if (isInputHidden || isOutputHidden) {
    return spent;
  }
  const { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0 } = spent;
  const cost = costUsd({ inputTokens, cachedInputTokens, outputTokens }, pricing);
  if (cost !== undefined) {
    spent.costUsd = cost;
  }
  return spent;
}

function textOf(text: string | undefined, maxCharacters: number): string | null {
  return text === undefined ? null : loggedText(text, maxCharacters);
}

/** The text, or nothing for an empty one. */
function notEmpty(text: string | undefined): string | undefined {
  return text === '' ? undefined : text;
}

/**
 * A failure's detail and, on a line of its own after it, what the service sent. An empty one
 * counts as none; undefined when neither is given.
 */
export function detailWithWords(
  detail: string | undefined,
  words: string | undefined,
): string | undefined {
  const told = [notEmpty(detail), notEmpty(words)].filter((text) => text !== undefined);
  return told.length === 0 ? undefined : told.join('\n');
}

/**
 * The texts the row keeps: of a call that was read as asked, and of one that was stopped, none.
 * Of a failed call, `response` is the model's text when it wrote any, else what the service sent
 * with the failure; `errorDetail` is the failure's detail and after it, on a line of its own,
 * what the service sent whenever `response` holds the model's text. So the service's words are
 * in one of the two, as far as that column's bound takes them. An empty text counts as none.
 */
function textsOf(facts: CallFacts): Pick<CallRecord, 'response' | 'errorDetail'> {
  if (facts.outcome === OUTCOME_ABORTED) {
    return { response: null, errorDetail: null };
  }
  if (facts.outcome === OUTCOME_OK) {
    const response = facts.isRepaired ? textOf(facts.raw, RESPONSE_MAX_CHARACTERS) : null;
    return { response, errorDetail: null };
  }
  const answer = notEmpty(facts.raw);
  const body = notEmpty(facts.errorBody);
  // With no answer the service's words stand in its place.
  const detail = detailWithWords(facts.detail, answer === undefined ? undefined : body);
  return {
    response: textOf(answer ?? body, RESPONSE_MAX_CHARACTERS),
    errorDetail: textOf(detail, DETAIL_MAX_CHARACTERS),
  };
}

/** The call's row of the log. Its columns take no empty value: what is unknown is 0 there. */
export function callRow(facts: CallFacts): CallRecord {
  const spent = spentOf(facts.usage, facts.model.pricing);
  return {
    attemptId: facts.attemptId,
    seq: facts.seq,
    field: facts.field,
    generation: facts.generation,
    serviceId: facts.model.serviceId,
    modelId: facts.model.modelId,
    outcome: facts.outcome,
    repaired: facts.outcome === OUTCOME_OK && facts.isRepaired,
    inputTokens: spent.inputTokens ?? 0,
    cachedInputTokens: spent.cachedInputTokens ?? 0,
    outputTokens: spent.outputTokens ?? 0,
    // An integer column like the counts, with the same bounds.
    ms: tokenCount(facts.usage.ms),
    costUsd: spent.costUsd ?? 0,
    ...textsOf(facts),
  };
}
