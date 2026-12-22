import {
  serviceCheckFailure,
  serviceKind,
  serviceStatus,
} from '@mythori/shared/schemas/model-services.ts';
import { z } from 'zod';
import type { ServiceCard } from '../types/services.ts';

export const SERVICES_PATH = '/api/model-services';

// The part of the backend's card the page uses. keyHint: the last characters of the key, an empty
// text for a key too short to show, null when there is no key.
const BACKEND_CARD = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: serviceKind,
  baseUrl: z.string().nullable(),
  keyHint: z.string().nullable(),
  status: serviceStatus,
  statusDetail: serviceCheckFailure.nullable(),
  isPlainHttpOutside: z.boolean(),
});

/**
 * Reads the backend's card of a model service. The properties are named one by one, so that no part
 * of the key goes further than this reading.
 */
export const serviceCard: z.ZodType<ServiceCard> = BACKEND_CARD.transform((card) => ({
  id: card.id,
  name: card.name,
  kind: card.kind,
  baseUrl: card.baseUrl,
  hasKey: card.keyHint !== null,
  status: card.status,
  statusDetail: card.statusDetail,
  isPlainHttpOutside: card.isPlainHttpOutside,
}));

export const serviceCards: z.ZodType<ServiceCard[]> = z.array(serviceCard);
