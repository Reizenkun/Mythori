import { z } from 'zod';
import { factName, factText, formGender, gender, termKind } from '../schemas/project/facts.ts';
import { languageTag } from '../schemas/project/languages.ts';
import { lineKind } from '../schemas/project/normalized.ts';
import { PROJECTS_PATH, projectParams, projectSummary } from './projects-api.ts';

// What the page of a game's facts and the data module agree on: the characters, the terms and the
// forms of address a translation keeps to, which of their fields a human set, and his edits of them.

/** GET: the facts of a project, with what one language of its translation says of them. */
export const FACTS_PATH = `${PROJECTS_PATH}/:projectId/facts` as const;
/** PUT: a human's edit of a character's card. */
export const CHARACTER_PATH = `${FACTS_PATH}/characters/:factId` as const;
/** PUT: a human's edit of a term. */
export const TERM_PATH = `${FACTS_PATH}/terms/:factId` as const;
/** PUT: a human's edit of a form of address. */
export const ADDRESS_PATH = `${FACTS_PATH}/addresses/:factId` as const;

/** 404: the project has no such fact of the kind the path names. */
export const FACT_NOT_FOUND = 'fact.not_found';
/** 409: another write held the project's facts for longer than the edit waits. */
export const FACTS_BUSY = 'facts.busy';
/** 409: the project has never had a fact, and what is asked for needs one. */
export const FACTS_NONE = 'facts.none';

export const factParams = projectParams.extend({ factId: z.uuid() });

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
  /** Whether different people of one name stand behind the card. A role has no gender. */
  isRole: z.boolean(),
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

/** A character a term is said of. */
const bearerView = z.object({
  characterId: z.string(),
  /** The character's name in the original. */
  sourceName: z.string(),
  /** The first scene and the last of the stretch he bears it in; both null for the whole game. */
  firstSceneId: z.string().nullable(),
  lastSceneId: z.string().nullable(),
});

export const termView = z.object({
  id: z.string(),
  /** As the original writes it. */
  source: z.string(),
  /** Null while nobody has said it. */
  termKind: termKind.nullable(),
  /** Whom it is said of, by their names in the original; none while nobody has said it. */
  bearers: z.array(bearerView),
  /** Null when no translation is agreed. */
  target: z.string().nullable(),
  /** The translations by the gender of the bearer; for a gender left out the target stands. */
  forms: z.partialRecord(formGender, z.string()),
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

function namesField(set: object): boolean {
  return Object.keys(set).length > 0;
}

const NO_FIELD = { error: 'An edit names a field to change.' };

// Each edit names only the fields the human changed: null empties one, and one left out stays as
// it is, whatever it holds by now. Strict: a field under a wrong name is refused, or the human
// would be told that it was saved.

export const characterEdit = z.strictObject({
  /** The language of the name, the manner and the note; the other fields are the same for all. */
  language: languageTag,
  set: z
    .strictObject({
      /**
       * A role has no gender, and the server empties none by itself: the edit that makes a card
       * with a gender a role is refused unless it sends `gender: null` too.
       */
      isRole: z.boolean().optional(),
      gender: gender.nullable().optional(),
      description: factText.nullable().optional(),
      name: factName.nullable().optional(),
      manner: factText.nullable().optional(),
      note: factText.nullable().optional(),
    })
    .refine(namesField, NO_FIELD),
});

export const termEdit = z.strictObject({
  language: languageTag,
  set: z
    .strictObject({
      target: factText.nullable().optional(),
      note: factText.nullable().optional(),
    })
    .refine(namesField, NO_FIELD),
});

export const addressEdit = z.strictObject({
  language: languageTag,
  /** Null says that the voice keeps no fixed form. */
  set: z.strictObject({ form: factText.nullable() }),
});

/**
 * The version the edit gave the facts; null when every field sent held its value already and was a
 * human's. A model's value that is sent as it stands becomes the human's: that is a version too.
 */
export const factEditAnswer = z.object({ version: z.number().int().positive().nullable() });
