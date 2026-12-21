import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ResolvedModel } from '../../model-choices/index.ts';
import type { CallUsage } from '../../model-layer/index.ts';

/**
 * One call's row of the log: every column the writer fills. The table's own insert type leaves
 * the columns with a default optional, so a forgotten count would be stored as 0 without a word.
 */
export interface CallRecord {
  attemptId: string;
  /** The call's number in its attempt. */
  seq: number;
  field: ModelField;
  serviceId: string;
  modelId: string;
  outcome: string;
  repaired: boolean;
  inputTokens: number;
  /** Of inputTokens, those the service read from its prompt cache. */
  cachedInputTokens: number;
  outputTokens: number;
  ms: number;
  costUsd: number;
  response: string | null;
  errorDetail: string | null;
}

/** A call's counts of tokens, as its row stores them. */
export interface CallTokens {
  inputTokens: number;
  /** Of inputTokens, those the service read from its prompt cache. */
  cachedInputTokens: number;
  outputTokens: number;
}

/** What a call's row is made from. */
export interface CallFacts {
  attemptId: string;
  seq: number;
  field: ModelField;
  model: Pick<ResolvedModel, 'serviceId' | 'modelId' | 'pricing'>;
  /** OUTCOME_OK, OUTCOME_ABORTED, or the ErrorClass the call failed with. */
  outcome: string;
  /** The answer could not be read as asked, and its lines were read all the same. */
  isRepaired: boolean;
  usage: CallUsage;
  /** What came back from the service. */
  raw?: string;
  /** The failure's detail. */
  detail?: string;
}
