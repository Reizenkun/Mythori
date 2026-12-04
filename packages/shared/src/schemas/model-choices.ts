import { z } from 'zod';
import { reasoningEffort } from './api.ts';

/** The five fields where the user picks a model: three roles, the uncensored model and the extraction agent. */
export const modelField = z.enum(['junior', 'middle', 'strong', 'uncensored', 'extraction_agent']);

/**
 * The longest model id a choice takes: the longest a service's model list keeps, whose id is the
 * key of an index PostgreSQL holds to 2,704 bytes. 500 UTF-16 units are at most 1,500 bytes of
 * UTF-8.
 */
export const MODEL_ID_MAX_CHARACTERS = 500;

/** Why a service chosen without a model is refused. */
export const MODEL_NEEDED_MESSAGE = 'A service is chosen together with its model.';

/** Why a model chosen without its service is refused. */
export const SERVICE_NEEDED_MESSAGE = 'A model is chosen together with its service.';

/** Why a choice of a service the workspace does not have is refused. */
export const SERVICE_NOT_FOUND_MESSAGE = 'No such service.';

/** The processing tiers a choice may ask for; a choice that asks none gets the service's ordinary one. */
export const serviceTier = z.enum(['flex', 'priority']);

/**
 * How a chosen model is called. A setting left out is the caller's own default; a temperature of
 * null sends none, for a model that takes none.
 */
export const modelChoiceParams = z.object({
  temperature: z.number().min(0).max(2).nullable().optional(),
  maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
  callsAtOnce: z.number().int().min(1).max(16).optional(),
  reasoning: reasoningEffort.optional(),
  serviceTier: serviceTier.optional(),
});

const NULL_CHARACTER = '\u0000';
/** The characters that end a line: line feed, carriage return, next line, line and paragraph separators. */
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/;

/**
 * A text PostgreSQL keeps as it is sent: it stores no null character, and puts U+FFFD in place of
 * a lone half of a surrogate pair, so a stored id would differ without a word.
 */
function isStorableText(text: string): boolean {
  return !text.includes(NULL_CHARACTER) && text.isWellFormed();
}

/** An id that names a model on one line: not blank, and no line break that would split it on the screen. */
function isOneLineName(text: string): boolean {
  return text.trim() !== '' && !LINE_BREAK.test(text);
}

const modelId = z
  .string()
  .min(1)
  .max(MODEL_ID_MAX_CHARACTERS)
  .refine(isStorableText, {
    error: 'A model id holds no null character and no lone half of a surrogate pair.',
  })
  .refine(isOneLineName, { error: 'A model id is not blank and holds no line break.' });

// Not strict: an unknown field, a fallback model among them, is dropped, never stored or returned.
export const modelChoiceInput = z
  .object({
    serviceId: z.uuid().nullable(),
    modelId: modelId.nullable(),
    params: modelChoiceParams,
  })
  .refine((input) => input.serviceId === null || input.modelId !== null, {
    path: ['modelId'],
    error: MODEL_NEEDED_MESSAGE,
  })
  .refine((input) => input.modelId === null || input.serviceId !== null, {
    path: ['serviceId'],
    error: SERVICE_NEEDED_MESSAGE,
  });

export const modelFieldParams = z.object({ field: modelField });
