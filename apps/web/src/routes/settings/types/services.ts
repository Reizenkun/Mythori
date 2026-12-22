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

/** Where the list stands. A list that is ready stays ready. */
export type ListState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'ready'; services: ServiceCard[] };

/** All the logic of the services reaches outside itself: the backend. None rejects. */
export interface ServiceDoors {
  list(): Promise<ApiAnswer<ServiceCard[]>>;
}

export interface Services {
  readonly list: ListState;
  /** A service the page acted on was no longer there. */
  readonly isGone: boolean;
  /** Reads the list, or reads it again after a failure. */
  load(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
