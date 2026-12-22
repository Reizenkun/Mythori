import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ResolvedModel } from '../../model-choices/index.ts';
import type { CallUsage, ErrorClass } from '../../model-layer/index.ts';

/** How a call ended: its answer was read, its own caller stopped it, or the class it failed with. */
export type CallOutcome = 'ok' | 'aborted' | ErrorClass;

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
  outcome: CallOutcome;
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

/** What a call spent, as far as it is known: a field left out is unknown. */
export interface CallSpent {
  inputTokens?: number;
  /** Of inputTokens, those the service read from its prompt cache. */
  cachedInputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/** What a call's row is made from. Only a call whose answer was read can have been repaired. */
export type CallFacts = {
  attemptId: string;
  seq: number;
  field: ModelField;
  model: Pick<ResolvedModel, 'serviceId' | 'modelId' | 'pricing'>;
  usage: CallUsage;
  /** What came back from the service. */
  raw?: string;
  /** The failure's detail. */
  detail?: string;
} & (
  | {
      outcome: 'ok';
      /** The answer could not be read as asked, and its lines were read all the same. */
      isRepaired: boolean;
    }
  | { outcome: 'aborted' | ErrorClass; isRepaired?: never }
);
