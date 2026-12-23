import { z } from 'zod';
import { storableText } from './projects.ts';

/** The most names a project gives to a prompt in one language. */
export const PROMPT_NAMES_LIMIT = 20_000;

export const PROMPT_NAME_ALIASES_LIMIT = 100;

export const promptNameKind = z.enum(['character', 'term']);

/**
 * A name with its agreed translation, as the translator's prompt lists it. Strict: a field under a
 * wrong name is refused, or it would be dropped and the prompt would lack it without a word.
 */
export const promptName = z.strictObject({
  kind: promptNameKind,
  /** As the original writes it; for a character, the name its lines have as their speaker. */
  source: storableText,
  /** Other names of the same character or thing in the original. */
  aliases: z.array(storableText).max(PROMPT_NAME_ALIASES_LIMIT),
  /** Null when no translation is agreed. */
  target: storableText.nullable(),
  /** What else the translator is told of it; for a character, where a line is the character's own. */
  note: storableText.nullable(),
  /** What the translator is told of a character whom the lines only name; null for a term. */
  mentionNote: storableText.nullable(),
});

/** A project's names in one language, in the order a prompt lists them. */
export const promptNames = z.array(promptName).max(PROMPT_NAMES_LIMIT);
