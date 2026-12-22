import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import type { Database, modelChoices } from '../../database/index.ts';
import type { ModelInfo, ProviderOptions } from '../../model-layer/index.ts';
import type { ServiceRow } from '../../model-services/index.ts';

/** A field's choice as the part reads its row. */
export type ChoiceRow = typeof modelChoices.$inferSelect;

/** What the part needs to reach a workspace's choices. */
export interface ModelChoicesAccess {
  db: Database;
  workspaceId: string;
  /**
   * Told the fields whose holds a save removed, after its commit. Returns at once and never throws:
   * the save's answer does not wait for the event.
   */
  holdsLifted: (workspaceId: string, fields: readonly ModelField[]) => void;
}

/** What became of a choice: the row as written; or a service the workspace does not have, so nothing was written. */
export type SetChoiceOutcome =
  /** `isHoldLifted`: the save removed the field's hold. */
  { kind: 'set'; choice: ChoiceRow; isHoldLifted: boolean } | { kind: 'service_not_found' };

/** A field's choice with what it takes to become a model: its service, and the list's entry for the model when the list has one. */
export interface Chosen {
  service: ServiceRow;
  modelId: string;
  params: ModelChoiceParams;
  info: ModelInfo | null;
}

/** A field's model, ready to call, with the settings it is called with. */
export interface ResolvedModel {
  model: unknown;
  serviceId: string;
  modelId: string;
  structured: 'native' | 'prompt';
  /** Absent: the step's own; null: none is sent. */
  temperature?: number | null;
  maxOutputTokens?: number;
  callsAtOnce?: number;
  providerOptions?: ProviderOptions;
  /** USD per million tokens; null when unknown. */
  pricing: { input: number; output: number; cacheRead: number | null } | null;
}
