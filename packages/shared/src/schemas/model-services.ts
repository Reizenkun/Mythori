import { z } from 'zod';
import { isServiceAddress } from '../tools/service-address.ts';
import { isServiceKey } from '../tools/service-key.ts';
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
  'redirected',
]);

/** Why a service of a kind that needs an address is refused without one: on its start and on a change. */
export const NEEDS_ADDRESS_MESSAGE = 'This kind of service needs an address.';

/** Why a change of a service's address without its key is refused: a stored key never follows the address alone. */
export const KEY_FOR_NEW_ADDRESS_MESSAGE = 'A new address needs the key again.';

/** Why a key sent without an address is refused: a key goes only to the address its giver named. */
export const KEY_WITH_ADDRESS_MESSAGE = 'A key is given together with the address it is for.';

/** Why a key a request header cannot carry unchanged is refused. */
export const KEY_CHARACTERS_MESSAGE =
  'A key is visible ASCII characters only: no space, no line break, no other character.';

/** Every kind but an OpenAI-compatible one has a default address of its own. */
export function needsAddress(kind: ServiceKind): boolean {
  return kind === 'openai-compatible';
}

const serviceName = z.string().trim().min(1);

// An empty or blank address is refused: no address is null.
const serviceAddress = z.string().trim().refine(isServiceAddress, {
  error: 'An address is http or https, with no user name or password.',
});

// An empty key is refused as empty alone: without the abort the rule of its characters would speak too.
const serviceKey = z
  .string()
  .trim()
  .min(1, { abort: true })
  .refine(isServiceKey, { error: KEY_CHARACTERS_MESSAGE });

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
  .refine(hasSomeField, { error: 'An update changes at least one field.' })
  .refine(hasAddressForKey, { path: ['baseUrl'], error: KEY_WITH_ADDRESS_MESSAGE });

export const serviceParams = z.object({ id: z.uuid() });

function hasSomeField(update: Record<string, unknown>): boolean {
  return Object.values(update).some((value) => value !== undefined);
}

// A key goes only to the address its giver named: the stored one may have moved since the giver
// read it. Removing the key sends it nowhere, so it needs no address.
function hasAddressForKey(update: { apiKey?: string | null; baseUrl?: string | null }): boolean {
  const isKeyGiven = typeof update.apiKey === 'string';
  return !isKeyGiven || update.baseUrl !== undefined;
}
