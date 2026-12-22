import type {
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
export type CardAction = 'check';

/** How the last action on a service ended, when it did not end well. */
export type CardNote =
  | { kind: 'trouble'; action: CardAction; trouble: Trouble }
  /** The service was changed while it was checked: the backend dropped what the check found. */
  | { kind: 'changed' };

/** Where the list stands. A list that is ready stays ready. */
export type ListState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'ready'; services: ServiceCard[] };

/** All the logic of the services reaches outside itself: the backend. None rejects. */
export interface ServiceDoors {
  list(): Promise<ApiAnswer<ServiceCard[]>>;
  /** Has the backend ask the service, and gives the service with what was found. */
  check(id: string): Promise<ApiAnswer<ServiceCard>>;
}

export interface Services {
  readonly list: ListState;
  /** By the service's id. */
  readonly busy: Readonly<Record<string, CardAction>>;
  /** By the service's id. */
  readonly notes: Readonly<Record<string, CardNote>>;
  /** The names of the services the page acted on and found no longer there. */
  readonly gone: readonly string[];
  /** Why the newest quiet reading of the list failed: what is shown may be old. */
  readonly stale: Trouble | null;
  /** A quiet reading of the list is out. */
  readonly isReading: boolean;
  /** Reads the list, or reads it again after a failure. */
  load(): Promise<void>;
  check(id: string): Promise<void>;
  /** Reads the ready list again behind what is shown; resolves when that has ended, well or not. */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
