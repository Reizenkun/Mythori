import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { z } from 'zod';
import type { Database } from '../../database/index.ts';
import type { EventHub } from '../../events/index.ts';
import type { MasterKey } from '../../keys/index.ts';
import type { ResolvedModel } from '../../model-choices/index.ts';
import type {
  CallUsage,
  Classified,
  ErrorClass,
  RequestOption,
  structuredCall,
} from '../../model-layer/index.ts';
import type { AttemptUsage, Claimed, Clock } from '../../queue/index.ts';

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
  /** The count of saves of the field's settings the call read before its model. */
  generation: number;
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
  /** The count of saves of the field's settings the call read before its model. */
  generation: number;
  model: Pick<ResolvedModel, 'serviceId' | 'modelId' | 'pricing'>;
  usage: CallUsage;
  /** The model's text as far as it was read. */
  raw?: string;
  /** What the service sent with a failure in place of an answer. */
  errorBody?: string;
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

/**
 * Something of a call could not be kept: its row, its role's hold, or the event of the hold; or
 * the proof that its failure is its job's own could not be read.
 */
export interface CallFault {
  message: string;
  cause: unknown;
}

export interface ModelCallsSetup {
  db: Database;
  masterKey: MasterKey;
  onFault: (fault: CallFault) => void;
  /** Where a hold's events go. */
  hub: Pick<EventHub, 'publish'>;
  /** The time in milliseconds; Date.now when left out. A test sets its own. */
  now?: Clock;
  /** For tests: the call in place of structuredCall. */
  call?: typeof structuredCall;
}

/** One call of a model field, as a job asks for it. */
export interface RoleCall<S extends z.ZodType> {
  field: ModelField;
  system: string;
  user: string;
  schema: S;
  shown?: z.ZodType;
  /** Used when the field's choice sets none. */
  temperature?: number | null;
  /** Used when the field's choice sets none. */
  maxOutputTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Reads an answer that could not be read as asked, from its text as it came; null when it reads
   * nothing. The text is as the service sent it and may hold the service's key, and what this
   * throws is thrown on by `call` as it is: it quotes no part of the text. `JSON.parse` quotes
   * the text in its error. The reader catches it itself.
   */
  readLines?: (raw: string) => z.infer<S> | null;
}

/**
 * How a job kind reads it: `waits` and `aborted` become a hand-back with `usage()`, `failed` a
 * failed outcome with the class, the reason and `usage()`.
 *
 * `leftOut`: the options the answered request went without, for the service turned them down; the
 * key is absent when there are none. A failure with a service class does not tell them.
 */
export type RoleCallResult<T> =
  | { kind: 'ok'; data: T; isRepaired: boolean; leftOut?: RequestOption[] }
  /**
   * The failure is the job's own and costs it an attempt. With an answer class the service answered
   * and the answer could not be used. With a service class the log holds an answer the role's
   * service gave another job of the workspace, under the same settings, between this failure and the
   * job's earlier one; the role's hold is written all the same, and `reason` is the service's words
   * as the hold keeps them. A job kind hands the class, the reason and `usage()` on in its failed
   * outcome; one that makes many requests may go on after an answer class (ANSWER_CLASSES).
   */
  | { kind: 'failed'; classified: Classified; reason?: string; leftOut?: RequestOption[] }
  /** The caller stopped it. */
  | { kind: 'aborted' }
  /**
   * The role waits: its hold stands, or this call wrote it. No attempt is paid for it. After a
   * hold that could not be written, which `onFault` is told, there may be none: the next call of
   * the role is then made with no pause. Nor is there one when the field's settings were saved
   * while the call was under way: its failure says nothing of the new settings.
   */
  | { kind: 'waits'; reason: string };

export interface AttemptCalls {
  /**
   * Calls the field's model and writes the call's row; a role that waits answers `waits` with no
   * request. Rejects in these cases: the database refused the reading of the role's hold, of the
   * field's count of saves or of its model, or the taking of a trial; the hold of a field with no
   * model or with an unreadable key could not be written; `readLines` threw, which is thrown on
   * once the call's row and its hold's step are written. The rows and the sum of the calls made
   * before stand. A job kind catches a rejection, tells its reason itself (that of a failed outcome
   * is kept only when the job is given up) and ends its attempt with an outcome that carries
   * `usage()`: an attempt whose work throws is recorded with no spending, though its calls were
   * paid.
   */
  call<S extends z.ZodType>(request: RoleCall<S>): Promise<RoleCallResult<z.infer<S>>>;
  /**
   * The sum of the attempt's calls, as its record takes it. A call still under way is not in it:
   * a kind that makes calls side by side reads it once all of them have ended.
   */
  usage(): AttemptUsage;
}

export interface ModelCalls {
  ofAttempt(claimed: Claimed): AttemptCalls;
}
