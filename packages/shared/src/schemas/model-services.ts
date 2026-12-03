import { z } from 'zod';
import { isServiceAddress } from '../service-address.ts';
import type { ServiceKind } from '../types/model-services.ts';

export const serviceKind = z.enum([
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'openai-compatible',
]);

/** How a service is asked for an answer that fits a schema: by the service's own means, or through the prompt. */
export const structuredMode = z.enum(['native', 'prompt']);

export const serviceStatus = z.enum(['ok', 'error', 'unchecked']);

/** Why the last check of a service failed. */
export const serviceCheckFailure = z.enum([
  'unreachable',
  'key_rejected',
  'billing',
  'bad_response',
  'key_unreadable',
]);

/** Why a service of a kind that needs an address is refused without one: on its start and on a change. */
export const NEEDS_ADDRESS_MESSAGE = 'This kind of service needs an address.';

/** Why a change of a service's address without its key is refused: a stored key never follows the address alone. */
export const KEY_FOR_NEW_ADDRESS_MESSAGE = 'A new address needs the key again.';

/** Every kind but an OpenAI-compatible one has a default address of its own. */
export function needsAddress(kind: ServiceKind): boolean {
  return kind === 'openai-compatible';
}

const serviceName = z.string().trim().min(1);

// An empty or blank address is refused: no address is null.
const serviceAddress = z.string().trim().refine(isServiceAddress, {
  error: 'An address is http or https, with no user name or password.',
});

const serviceKey = z.string().trim().min(1);

// Not strict: an unknown field is dropped, since an issue about it would name the field sent.
export const serviceInput = z
  .object({
    name: serviceName,
    kind: serviceKind,
    baseUrl: serviceAddress.nullable(),
    apiKey: serviceKey.nullable(),
    structuredMode: structuredMode.nullable().optional(),
  })
  .refine((input) => input.baseUrl !== null || !needsAddress(input.kind), {
    path: ['baseUrl'],
    error: NEEDS_ADDRESS_MESSAGE,
  });

export const serviceUpdate = z
  .object({
    name: serviceName.optional(),
    baseUrl: serviceAddress.nullable().optional(),
    apiKey: serviceKey.nullable().optional(),
    structuredMode: structuredMode.nullable().optional(),
  })
  .refine(hasSomeField, { error: 'An update changes at least one field.' });

export const serviceParams = z.object({ id: z.uuid() });

function hasSomeField(update: Record<string, unknown>): boolean {
  return Object.values(update).some((value) => value !== undefined);
}
