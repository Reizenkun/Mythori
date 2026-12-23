import { z } from 'zod';
import { keyText, storableText } from './projects.ts';

/**
 * What a fact of the game is about: a character, whose card it is; a term; how a voice addresses
 * the one it speaks to; or who narrates a scene.
 */
export const factKind = z.enum(['character', 'term', 'address', 'narrator']);

/**
 * A character's gender. `not_shown`: the game does not show it, and a translation must not either.
 * That nobody has said it yet is none of these words, but an empty field.
 */
export const gender = z.enum(['male', 'female', 'other', 'not_shown']);

/** The genders of a bearer that a term has a form of its own for. */
export const formGender = gender.extract(['male', 'female', 'other']);

/** What a term names. */
export const termKind = z.enum(['person', 'place', 'item', 'ability', 'organization', 'other']);

/** The person a scene is narrated in: the first, «I», may be one of the characters. */
export const narratorPerson = z.enum(['first', 'second', 'third']);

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

const termForm = factText.nullable().optional();

/**
 * The translations of a term by the gender of the one it is said of. One left out stays as it is,
 * and null takes it away. Strict: a form under a wrong name is refused, or it would be dropped.
 */
export const termForms = z.strictObject({ male: termForm, female: termForm, other: termForm });

/**
 * A character a term is said of: from the first scene to the last, both included, or in the whole
 * game when neither is given.
 */
export const bearer = z
  .strictObject({
    characterId: z.uuid(),
    firstSceneId: z.uuid().optional(),
    lastSceneId: z.uuid().optional(),
  })
  .refine(
    ({ firstSceneId, lastSceneId }) => (firstSceneId === undefined) === (lastSceneId === undefined),
    { error: 'A stretch of scenes is given by its first scene and its last, not by one of them.' },
  );
