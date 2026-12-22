import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type {
  ServiceCheckFailure,
  ServiceKind,
  StructuredMode,
} from '@mythori/shared/types/model-services.ts';
import type { Database, modelServices } from '../../database/index.ts';
import type { EncryptedServiceKey, MasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';

/** A model service's row as the part reads it. */
export type ServiceRow = typeof modelServices.$inferSelect;

/** What the part needs to reach a workspace's services and read their keys. */
export interface ModelServicesAccess {
  db: Database;
  workspaceId: string;
  masterKey: MasterKey;
  /**
   * Told the fields whose holds a change of a service or a check that passed removed, after its
   * commit. Returns at once and never throws: the request's answer does not wait for the event.
   */
  holdsLifted: (workspaceId: string, fields: readonly ModelField[]) => void;
}

/** A service to add; its key already encrypted. */
export interface NewService {
  name: string;
  kind: ServiceKind;
  baseUrl: string | null;
  key: EncryptedServiceKey | null;
  structuredMode: StructuredMode | null;
}

/** The fields a change sets; a field left out stays as it is, and null empties it. */
export interface ServiceChange {
  name?: string;
  baseUrl?: string | null;
  key?: EncryptedServiceKey | null;
  structuredMode?: StructuredMode | null;
}

/**
 * What became of a change: the service as changed; gone; or a new address asked of a service
 * that holds a key, with no key in the same change, so nothing was written.
 */
export type ChangeOutcome =
  /** `lifted`: the fields whose holds the change removed, by field. */
  | { kind: 'changed'; service: ServiceRow; lifted: ModelField[] }
  | { kind: 'not_found' }
  | { kind: 'key_needed' };

/** What became of a removal: a service a model field has chosen stays, with the fields named. */
export type RemoveOutcome =
  | { kind: 'removed' }
  | { kind: 'not_found' }
  | { kind: 'in_use'; fields: ModelField[] };

/** What a check of a service found: its list of models, or why it got none. */
export type CheckOutcome =
  | { status: 'ok'; models: ModelInfo[] }
  | { status: 'error'; failure: ServiceCheckFailure };

/**
 * What became of saving a check: the service as saved; gone; or its kind, address or key
 * changed since the check read it, so the check says nothing of it and nothing was written.
 */
export type SaveCheckOutcome =
  /** `lifted`: the fields whose holds a check that passed removed, by field; none after a failed one. */
  | { kind: 'saved'; service: ServiceRow; lifted: ModelField[] }
  | { kind: 'not_found' }
  | { kind: 'changed' };
