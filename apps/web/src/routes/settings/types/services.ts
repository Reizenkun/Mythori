import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type {
  ModelServiceInput,
  ServiceCheckFailure,
  ServiceKind,
  ServiceStatus,
} from '@mythori/shared/types/model-services.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';

/** A model service as the page holds it. */
export interface ServiceCard {
  id: string;
  name: string;
  kind: ServiceKind;
  baseUrl: string | null;
  /** Whether a key is saved: never the key or a part of it. */
  hasKey: boolean;
  status: ServiceStatus;
  statusDetail: ServiceCheckFailure | null;
  /** The backend's word on the address: what is sent to it can be read on the way. */
  isPlainHttpOutside: boolean;
}

/** What the page is doing with a service. */
export type CardAction = 'check' | 'key' | 'remove';

/** How the last action on a service ended, when it did not end well. */
export type CardNote =
  | {
      kind: 'trouble';
      action: CardAction;
      trouble: Trouble;
      /**
       * Nobody knows whether the action was carried out: this request may have reached the backend,
       * or an earlier one of the same action did and no answer since has told how it ended.
       */
      isInDoubt: boolean;
    }
  /** The service was changed while it was checked: the backend dropped what the check found. */
  | { kind: 'changed' }
  /**
   * The service was not deleted: a model of it is chosen in these fields. None are named when the
   * backend named none.
   */
  | { kind: 'in_use'; fields: ModelField[] };

/** Where the list stands. A list that is ready stays ready. */
export type ListState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'ready'; services: ServiceCard[] };

/** What the form of a new service holds, as it was typed. */
export interface DraftText {
  kind: ServiceKind;
  name: string;
  address: string;
  key: string;
}

/** What is wrong with a draft: a field, or, for `other`, something no field shows. */
export type DraftFault = 'name' | 'address' | 'key_missing' | 'key_form' | 'other';

/** A draft as the backend takes it, or what keeps it from being sent. */
export type DraftReading =
  | { kind: 'ready'; draft: ModelServiceInput }
  | { kind: 'faulty'; faults: DraftFault[] };

/** A new key with the address it is for: the backend takes the two together only. */
export interface KeyUpdate {
  apiKey: string;
  baseUrl: string | null;
}

/** What is wrong with a new key, or, for `other`, with what is sent beside it. */
export type KeyFault = 'key_missing' | 'key_form' | 'other';

/** A new key as the backend takes it, or what keeps it from being sent. */
export type KeyReading = { kind: 'ready'; update: KeyUpdate } | { kind: 'faulty'; fault: KeyFault };

/**
 * How a replacement of a key ended. After a fault, and when busy, nothing was sent; after a failure
 * the card's note says why, or the service is among the gone.
 */
export type KeyOutcome = 'saved' | KeyFault | 'failed' | 'busy';

/** How an add ended. */
export type AddOutcome =
  | { kind: 'added' }
  /** Nothing was sent. */
  | { kind: 'invalid'; faults: DraftFault[] }
  /**
   * In doubt: this request may have reached the backend, or an earlier add did and the list has not
   * been read well since, so a service may have been added.
   */
  | { kind: 'trouble'; trouble: Trouble; isInDoubt: boolean }
  /** Nothing was sent: the list is not ready, another add is out, or the page is stopped. */
  | { kind: 'busy' };

/**
 * All the logic of the services reaches outside itself: the backend. None rejects. The writes take
 * no signal: an action the user pressed is sent to its end also when the page is left; its answer
 * then reaches no one.
 */
export interface ServiceDoors {
  list(): Promise<ApiAnswer<ServiceCard[]>>;
  /** Saves a new service, and gives it as saved: not checked yet. */
  add(draft: ModelServiceInput): Promise<ApiAnswer<ServiceCard>>;
  /** Has the backend ask the service, and gives the service with what was found. */
  check(id: string): Promise<ApiAnswer<ServiceCard>>;
  /** Saves a new key, and gives the service as saved: not checked yet. */
  replaceKey(id: string, update: KeyUpdate): Promise<ApiAnswer<ServiceCard>>;
  /** Deletes the service with its key. What a good answer holds is not read. */
  remove(id: string): Promise<ApiAnswer<unknown>>;
}

export interface Services {
  readonly list: ListState;
  /** By the service's id. */
  readonly busy: Readonly<Record<string, CardAction>>;
  /** By the service's id. */
  readonly notes: Readonly<Record<string, CardNote>>;
  /** A new service is sent, and it is not known yet how that ended. */
  readonly isAdding: boolean;
  /**
   * The names of the services the page deleted, or that an answer or a good reading found no longer
   * there. Each is told once; the next action the user presses empties the list.
   */
  readonly gone: readonly string[];
  /** Why the newest quiet reading of the list failed: what is shown may be old. */
  readonly stale: Trouble | null;
  /** A quiet reading of the list is out. */
  readonly isReading: boolean;
  /** Reads the list, or reads it again after a failure. */
  load(): Promise<void>;
  /**
   * Sends a new service. A service that was added is checked at once, on its own card. An add in
   * doubt ends when the list was read again, well or not.
   */
  add(text: DraftText): Promise<AddOutcome>;
  check(id: string): Promise<void>;
  /**
   * Saves a new key of the service. A service whose key was saved is checked at once, on its own
   * card. A replacement without an answer ends when the list was read again, well or not.
   */
  replaceKey(id: string, key: string): Promise<KeyOutcome>;
  /**
   * Deletes the service. A deleted one is among the gone. A delete without an answer, or answered
   * that the service is not there, ends when the list was read again, well or not.
   */
  remove(id: string): Promise<void>;
  /** Reads the ready list again behind what is shown; resolves when that has ended, well or not. */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
