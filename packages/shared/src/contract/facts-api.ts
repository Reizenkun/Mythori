import { z } from 'zod';
import { gender, termKind } from '../schemas/project/facts.ts';
import { languageTag } from '../schemas/project/languages.ts';
import { lineKind } from '../schemas/project/normalized.ts';
import { PROJECTS_PATH, projectSummary } from './projects-api.ts';

// What the page of a game's facts and the data module agree on: the characters, the terms and the
// forms of address a translation keeps to, and which of their fields a human set.

/** GET: the facts of a project, with what one language of its translation says of them. */
export const FACTS_PATH = `${PROJECTS_PATH}/:projectId/facts` as const;

/** A language left out is the first the project is translated into; the answer names it. */
export const factsQuery = z.object({ language: languageTag.optional() });

/**
 * The names of the fact's fields that a human set or had set by his word, one he left empty among
 * them.
 */
const humanFields = z.array(z.string());

export const characterView = z.object({
  id: z.string(),
  /** As the original writes it. */
  sourceName: z.string(),
  /** Other names of the character in the original. */
  aliases: z.array(z.string()),
  /** Whether the project's files name the character as a speaker. */
  isSpeaker: z.boolean(),
  /** Null while nobody has said it. */
  gender: gender.nullable(),
  description: z.string().nullable(),
  /** The name in the language of the answer. */
  name: z.string().nullable(),
  /** How the character's manner of speech is given in that language. */
  manner: z.string().nullable(),
  note: z.string().nullable(),
  humanFields,
});

export const termView = z.object({
  id: z.string(),
  /** As the original writes it. */
  source: z.string(),
  /** Null while nobody has said it. */
  termKind: termKind.nullable(),
  /** Null when no translation is agreed. */
  target: z.string().nullable(),
  note: z.string().nullable(),
  humanFields,
});

/** Whose form of address it is: a character's, or that of the lines of a kind nobody speaks. */
const voice = z.union([
  z.object({ speakerId: z.string(), sourceName: z.string() }),
  z.object({ lineKind }),
]);

export const addressView = z.object({
  id: z.string(),
  voice,
  /**
   * How the voice addresses the one it speaks to. Null when the language has no form for it, and
   * when a human said that the voice keeps no fixed one: `humanFields` names it then.
   */
  form: z.string().nullable(),
  humanFields,
});

export const factsAnswer = z.object({
  project: projectSummary,
  language: z.string(),
  /** Raised by one with every change of the facts; 0 while the project has never had one. */
  version: z.number().int().nonnegative(),
  /** By their names in the original. */
  characters: z.array(characterView),
  /** By their sources. */
  terms: z.array(termView),
  /** Those of the characters first, by their names in the original. */
  addresses: z.array(addressView),
});
