import { modelChoiceParams, modelField } from '@mythori/shared/schemas/model-choices.ts';
import {
  serviceCheckFailure,
  serviceKind,
  serviceStatus,
} from '@mythori/shared/schemas/model-services.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { z } from 'zod';
import type { Refusal } from '../../../lib/types/api.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';
import type { FieldChoice, ModelOption } from '../types/choices.ts';
import type { ServiceCard } from '../types/services.ts';

export const SERVICES_PATH = '/api/model-services';
export const CHOICES_PATH = '/api/model-choices';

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

/** Reads the backend's choice of a model for one field. */
export const fieldChoice: z.ZodType<FieldChoice> = z.object({
  field: modelField,
  serviceId: z.uuid().nullable(),
  modelId: z.string().nullable(),
  params: modelChoiceParams,
});

export const fieldChoices: z.ZodType<FieldChoice[]> = z.array(fieldChoice);

/** Reads a service's stored list. Of what the list says of a model the page takes its name alone. */
export const modelOptions: z.ZodType<ModelOption[]> = z.array(
  z.object({ id: z.string(), name: z.string().nullable() }),
);

const FIELDS_IN_USE = z.array(modelField);

/** The fields a refused delete names as using the service; none when it names them in no way we know. */
export function fieldsInUse(refusal: Refusal): ModelField[] {
  const read = FIELDS_IN_USE.safeParse(refusal.details.fields);
  return read.success ? read.data : [];
}

/**
 * Whether the request may have reached the backend, so that nobody knows whether it was carried
 * out. A refusal is taken as an answer that it was not: the routes of the services and of the
 * choices do nothing that can fail once their write is confirmed. A write whose confirmation the
 * database lost is refused too, and is told as not carried out though it may stand. A call that was
 * never sent changed nothing.
 */
export function isOutcomeUnknown(trouble: Trouble): boolean {
  if (trouble.status === 'refused') {
    return false;
  }
  const { failure } = trouble;
  switch (failure.kind) {
    case 'no_backend':
      return false;
    // A path or a body that cannot be sent ends the call before anything is asked.
    case 'invalid_call':
      return failure.part === 'answer';
    case 'unreachable':
    case 'timeout':
    case 'aborted':
    case 'unreadable':
      return true;
    default:
      return failure satisfies never;
  }
}
