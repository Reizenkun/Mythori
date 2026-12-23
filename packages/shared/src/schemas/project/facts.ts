import { z } from 'zod';
import { keyText, storableText } from './projects.ts';

/**
 * What a fact of the game is about: a character, whose card it is; a term; or how a voice addresses
 * the one it speaks to.
 */
export const factKind = z.enum(['character', 'term', 'address']);

/**
 * A character's gender. `not_shown`: the game does not show it, and a translation must not either.
 * That nobody has said it yet is none of these words, but an empty field.
 */
export const gender = z.enum(['male', 'female', 'other', 'not_shown']);

/** What a term names. */
export const termKind = z.enum(['person', 'place', 'item', 'ability', 'organization', 'other']);

/** The longest text of a fact: a term and its translation, a description, a note. */
export const FACT_TEXT_MAX_CHARACTERS = 10_000;

/** The most texts in one list of a fact, as the other names of a character are. */
export const FACT_LIST_LIMIT = 100;

/** A text of a fact. One that is not there is null, so a blank one is refused. */
export const factText = storableText
  .max(FACT_TEXT_MAX_CHARACTERS)
  .refine((text) => text.trim() !== '', { error: 'A text of a fact is not blank.' });

/** The name of a character, in the original or in a translation. */
export const factName = keyText.refine((name) => name.trim() !== '', {
  error: 'The name of a character is not blank.',
});
