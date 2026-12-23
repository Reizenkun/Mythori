import { z } from 'zod';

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
