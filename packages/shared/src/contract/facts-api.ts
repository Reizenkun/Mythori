import { z } from 'zod';
import {
  bearer,
  FACT_LIST_LIMIT,
  factKind,
  factName,
  factText,
  formGender,
  gender,
  narratorPerson,
  termForms,
  termKind,
} from '../schemas/project/facts.ts';
import { languageTag } from '../schemas/project/languages.ts';
import { lineKind } from '../schemas/project/normalized.ts';
import { changedBy } from '../schemas/project/projects.ts';
import { PROJECTS_PATH, projectParams, projectSummary } from './projects-api.ts';

// What the page of a game's facts and the data module agree on: the characters, the terms and the
// forms of address a translation keeps to, which of their fields a human set, his edits of them, and
// the lines a change of a fact touches.

/** GET: the facts of a project, with what one language of its translation says of them. */
export const FACTS_PATH = `${PROJECTS_PATH}/:projectId/facts` as const;
/** PUT: a human's edit of a character's card. */
export const CHARACTER_PATH = `${FACTS_PATH}/characters/:factId` as const;
/** PUT: a human's edit of a term. */
export const TERM_PATH = `${FACTS_PATH}/terms/:factId` as const;
/** PUT: a human's edit of a form of address. */
export const ADDRESS_PATH = `${FACTS_PATH}/addresses/:factId` as const;
/**
 * GET: who narrates a scene, the same for every language. PUT: a human's word about it. 404 with
 * the code of a scene when the project has no such one.
 */
export const NARRATOR_PATH = `${FACTS_PATH}/narrators/:sceneId` as const;
/** GET: the changes of a project's facts that touch lines of one language of its translation. */
export const FACT_CHANGES_PATH = `${FACTS_PATH}/changes` as const;
/** GET: one of them, by the version it gave the facts. */
export const FACT_CHANGE_PATH = `${FACT_CHANGES_PATH}/:version` as const;
/** GET: a window of the lines it touches. */
export const FACT_CHANGE_LINES_PATH = `${FACT_CHANGE_PATH}/lines` as const;

/** 404: the project has no such fact of the kind the path names. */
export const FACT_NOT_FOUND = 'fact.not_found';
/** 409: another write held the project's facts for longer than the edit waits. */
export const FACTS_BUSY = 'facts.busy';
/** 409: the project has never had a fact, and what is asked for needs one. */
export const FACTS_NONE = 'facts.none';
/** 404: no change of what the project's facts say in the language made this version. */
export const FACT_CHANGE_NOT_FOUND = 'fact_change.not_found';

// The largest number an integer column of PostgreSQL holds: a query with a larger one fails.
const VERSION_MAX = 2_147_483_647;

const count = z.number().int().nonnegative();

export const factParams = projectParams.extend({ factId: z.uuid() });
export const changeParams = projectParams.extend({
  version: z.coerce.number().int().positive().max(VERSION_MAX),
});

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
  /**
   * Whom it is said of, by their names in the original. None while nobody has said it, and when a
   * human said that it is none of the characters: `humanFields` names `bearers` then.
   */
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

export const narratorAnswer = z.object({
  /** Null while nobody has said anything of the scene. */
  narrator: z
    .object({
      /** Null when a human took his word back: `humanFields` names it then. */
      person: narratorPerson.nullable(),
      /**
       * The card of the one who says «I», with its name in the original. Null too when he is none of
       * the characters, and when nobody has said who he is: `humanFields` names `characterId` in the
       * first case alone.
       */
      character: z.object({ id: z.string(), sourceName: z.string() }).nullable(),
      humanFields,
    })
    .nullable(),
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
  /** The language of the translation, its forms and the note; the other fields are the same for all. */
  language: languageTag,
  set: z
    .strictObject({
      termKind: termKind.nullable().optional(),
      /**
       * All it is said of from now on: whoever is left out is said of no more. An empty list says
       * that it is none of the characters.
       */
      bearers: z.array(bearer).max(FACT_LIST_LIMIT).optional(),
      target: factText.nullable().optional(),
      /** A gender left out keeps its form, and null takes one away. */
      forms: termForms.optional(),
      note: factText.nullable().optional(),
    })
    .refine(namesField, NO_FIELD),
});

export const addressEdit = z.strictObject({
  language: languageTag,
  /** Null says that the voice keeps no fixed form. */
  set: z.strictObject({ form: factText.nullable() }),
});

/** It names no language: who narrates is the same for all. */
export const narratorEdit = z.strictObject({
  set: z
    .strictObject({
      person: narratorPerson.nullable().optional(),
      /**
       * The card of the one who says «I»: only the first person has one. Null says that he is none
       * of the characters; until one of the two is sent, who says «I» stays an open question.
       */
      characterId: z.uuid().nullable().optional(),
    })
    .refine(namesField, NO_FIELD),
});

/**
 * The version the edit gave the facts; null when every field sent held its value already and was a
 * human's. A model's value that is sent as it stands becomes the human's: that is a version too.
 */
export const factEditAnswer = z.object({
  version: z.number().int().positive().nullable(),
  /** How many different lines say or name the changed fact; 0 when nothing was changed. */
  lines: count,
});

/** The changed fields of a fact by their names. */
const values = z.record(z.string(), z.unknown());

/** What a change did to what the original says of a fact, or to what a language does. */
export const changedRow = z.object({
  changeId: z.string(),
  factId: z.string(),
  fact: factKind,
  /**
   * What the fact is of, as the original writes it: a character's name, that of the speaker of a
   * form of address, or a term. The kind of lines for a form of address nobody speaks. For who
   * narrates a scene, the scene's title, or its key when it has none.
   */
  label: z.union([z.string(), z.object({ lineKind })]),
  /** The scene, for who narrates it; null for every other fact. */
  sceneId: z.string().nullable(),
  /** Null for what the original says of the fact. */
  language: z.string().nullable(),
  /** As they were; null when the language said nothing of the fact yet. */
  before: values.nullable(),
  /** The same fields as they are since. */
  after: values,
});

/** A change of a project's facts, with the lines it touches counted in one language. */
export const changeView = z.object({
  /** The version it gave the facts. */
  version: z.number().int().positive(),
  /** In ms. */
  at: z.number(),
  changedBy,
  /** What the original says of the fact first. */
  rows: z.array(changedRow),
  /** The lines that say or name the fact. */
  lines: count,
  /** Of them, those whose translation was made by the facts from before the change. */
  waiting: count,
  /**
   * Of the waiting ones, those a human changed last, or the program on his word: a new translation
   * keeps them.
   */
  waitingKept: count,
});

/** A change as it is told alone. */
export const changeDetails = changeView.extend({
  /**
   * Of its lines, those with a title that several characters bear in the line's scene: the changed
   * term, or one the changed character bears.
   */
  severalBearers: count,
});

export const changesAnswer = z.object({
  project: projectSummary,
  language: z.string(),
  /** The newest first. One that touches no line is left out. */
  changes: z.array(changeView),
});

export const changeAnswer = z.object({
  project: projectSummary,
  language: z.string(),
  change: changeDetails,
});

/** A line a change touches, with its translation. */
export const changeLine = z.object({
  lineId: z.string(),
  /** Null for a line of a project whose files have no scenes, as the two fields after it are. */
  sceneId: z.string().nullable(),
  sceneKey: z.string().nullable(),
  /** Null too for a scene without a name of its own: its key names it. */
  sceneTitle: z.string().nullable(),
  /** Its place in the scene, from 0. */
  position: count,
  /** The speaker's name as the player sees it, else as the files name him; null for none. */
  speaker: z.string().nullable(),
  source: z.string(),
  /** Null for a line that has no translation, or a cleared one. */
  text: z.string().nullable(),
  /** Null for a line that never had one. */
  lastChangedBy: changedBy.nullable(),
  /** Whether its translation was made by the facts from before the change. */
  isWaiting: z.boolean(),
});

export const changeLinesAnswer = z.object({
  language: z.string(),
  /** By the order of the scenes and of the lines in each: the window's places count in it, from 0. */
  lines: z.array(changeLine),
});
