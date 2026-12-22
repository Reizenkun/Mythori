import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import type { Database, modelCalls } from '../../database/index.ts';
import type { NewEvent } from '../../events/index.ts';
import type { MasterKey } from '../../keys/index.ts';
import type { ModelInfo, structuredCall } from '../../model-layer/index.ts';
import type { Claimed } from '../../queue/index.ts';
import type { CallFault, ModelCalls } from './model-calls.ts';
import type { RoleHold } from './role-holds.ts';

/** What the tests of the calling point work with. */
export interface CallsBench {
  db: Database;
  workspaceId: string;
  masterKey: MasterKey;
  /** Every fault told to the bench's own sink and not yet looked at. */
  faults: CallFault[];
  /** The time the point reads, in milliseconds. It moves only when a test sets it. */
  clock: { now: number };
  /** The events the point's hub stored, in the store's order. */
  events: NewEvent[];
  /**
   * Holds the next event not held yet until the test settles what this gives; a rejection refuses
   * the event.
   */
  holdEvent(): PromiseWithResolvers<void>;
  /** The field's hold as stored, or null. */
  holdOfField(field: ModelField): Promise<RoleHold | null>;
  /** Removes every hold. */
  clearHolds(): Promise<void>;
  claimNew(): Promise<Claimed>;
  /**
   * A service of the kind openai-compatible at the address; its key is encrypted with
   * `sealedWith`, the bench's master key by default.
   */
  aServiceAt(baseUrl: string, serviceKey: string, sealedWith?: MasterKey): Promise<string>;
  /** Sets the field's choice: inserts it, or replaces the one there. */
  choose(
    field: ModelField,
    serviceId: string,
    modelId: string,
    params?: ModelChoiceParams,
  ): Promise<void>;
  /** The model's row of the service's list, with these prices. */
  price(
    serviceId: string,
    modelId: string,
    pricing: NonNullable<ModelInfo['pricing']>,
  ): Promise<void>;
  /** Removes every choice of the workspace. */
  clearChoices(): Promise<void>;
  /**
   * The point over the bench's database, master key, clock and store of events. `call` stands in
   * for structuredCall; `onFault` replaces the bench's own sink.
   */
  calls(call?: typeof structuredCall, onFault?: (fault: CallFault) => void): ModelCalls;
  /** The attempt's rows of the log as stored, by their number. */
  rowsOf(attemptId: string): Promise<(typeof modelCalls.$inferSelect)[]>;
}
