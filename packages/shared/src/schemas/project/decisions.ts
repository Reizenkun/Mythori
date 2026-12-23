import { z } from 'zod';

/**
 * What a decision asks of the game's facts. A speaker has no card; a character has no gender; a
 * term that names a person is said of nobody; a scene has no narrator. In one language of the
 * translation: a character has no name; a term has no form for the gender of a bearer; one word of
 * the original has two translations.
 */
export const decisionQuestion = z.enum([
  'speaker_card',
  'character_gender',
  'term_bearer',
  'scene_narrator',
  'character_name',
  'term_form',
  'term_translations',
]);

/** The questions asked of one language of the translation; the others are asked of the original. */
export const LANGUAGE_QUESTIONS = [
  'character_name',
  'term_form',
  'term_translations',
] as const satisfies readonly z.infer<typeof decisionQuestion>[];

/**
 * `open`: it waits for an answer. `settled`: the facts lack no more what it asked for. `kept`: a
 * human answered that the facts are right as they are, and it is not asked again.
 */
export const decisionState = z.enum(['open', 'settled', 'kept']);
