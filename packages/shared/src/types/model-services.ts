import type { z } from 'zod';
import type {
  serviceCheckFailure,
  serviceInput,
  serviceKind,
  serviceStatus,
  serviceUpdate,
  structuredMode,
} from '../schemas/model-services.ts';

export type ServiceKind = z.infer<typeof serviceKind>;
export type StructuredMode = z.infer<typeof structuredMode>;
export type ServiceStatus = z.infer<typeof serviceStatus>;
export type ServiceCheckFailure = z.infer<typeof serviceCheckFailure>;
export type ModelServiceInput = z.infer<typeof serviceInput>;
export type ModelServiceUpdate = z.infer<typeof serviceUpdate>;

/** A model service as the API shows it: never its key, only the key's last characters. */
export interface ModelService {
  id: string;
  name: string;
  kind: ServiceKind;
  baseUrl: string | null;
  /** Last characters of the key; empty for a key too short to show; null when there is no key. */
  keyHint: string | null;
  structuredMode: StructuredMode | null;
  enabled: boolean;
  status: ServiceStatus;
  statusDetail: ServiceCheckFailure | null;
  checkedAt: string | null;
  createdAt: string;
  isPlainHttpOutside: boolean;
}
