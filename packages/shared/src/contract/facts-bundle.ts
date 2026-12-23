import { z } from 'zod';
import { FACT_LIST_LIMIT, factName, factText, gender, termKind } from '../schemas/project/facts.ts';
import { languageTag } from '../schemas/project/languages.ts';
import { lineKind } from '../schemas/project/normalized.ts';
import { keyText } from '../schemas/project/projects.ts';

// The second part of an earlier project, handed over as its lines are: what the game's characters,
// terms and forms of address are, and which of it a human set. The writer takes nothing on trust,
// so every object is strict here too.

export const FACTS_BUNDLE_FORMAT = 1;

/** The most characters a bundle holds, the most terms, and the most forms of address. */
export const BUNDLE_FACTS_LIMIT = 10_000;

/** The fields of a character that a human can have set. */
const characterField = z.enum(['gender', 'description', 'name', 'manner', 'note']);

const character = z.strictObject({
  key: keyText,
  /** As the original writes the name: the speaker the character's lines name. */
  sourceName: factName,
  /** Other names of the same character in the original. */
  aliases: z.array(factName).max(FACT_LIST_LIMIT),
  gender: gender.nullable(),
  /** Who the character is. */
  description: factText.nullable(),
  /** The name in the translation. */
  name: factName.nullable(),
  /** How the character's way of speaking is to be given in the translation. */
  manner: factText.nullable(),
  /** What else the translator has to know. */
  note: factText.nullable(),
  /** The fields a human set, one he left empty among them. */
  byHuman: z.array(characterField).max(characterField.options.length),
});

const term = z.strictObject({
  key: keyText,
  source: factText,
  termKind: termKind.nullable(),
  /** Null when no translation is agreed. */
  target: factText.nullable(),
  /** The translations nobody is to write. */
  forbidden: z.array(factText).max(FACT_LIST_LIMIT),
  note: factText.nullable(),
  isByHuman: z.boolean(),
});

/** How a voice addresses the one it speaks to: a character's voice, or that of a text nobody says. */
const address = z.strictObject({
  key: keyText,
  voice: z.union([z.strictObject({ characterKey: keyText }), z.strictObject({ lineKind })]),
  /** The language's own word for the form. */
  form: factText,
  /** The line of the game the form was chosen by. */
  quote: factText.nullable(),
  isByHuman: z.boolean(),
});

/**
 * The facts of a project in the one language it is translated into. It checks the form of each
 * part alone, and leaves three things to the writer. No key stands twice in one list. No two
 * characters have one name, and no voice has two forms of address. A voice's character is in the
 * bundle.
 */
export const factsBundle = z.strictObject({
  format: z.literal(FACTS_BUNDLE_FORMAT),
  /** The mark of the project's lines: it names the project where it came from. */
  mark: keyText,
  language: languageTag,
  characters: z.array(character).max(BUNDLE_FACTS_LIMIT),
  terms: z.array(term).max(BUNDLE_FACTS_LIMIT),
  addresses: z.array(address).max(BUNDLE_FACTS_LIMIT),
});
