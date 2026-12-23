import { z } from 'zod';
import { decisionQuestion } from '../schemas/project/decisions.ts';
import { formGender, gender } from '../schemas/project/facts.ts';
import { FACTS_PATH, factsQuery } from './facts-api.ts';
import { PROJECTS_PATH, projectSummary, queriedPosition } from './projects-api.ts';

// What the page of the questions about a game's facts and the data module agree on. A decision is
// one such question, kept with the lines it is about until the facts answer it.

const count = z.number().int().nonnegative();

/**
 * POST: goes through the facts of a project and its lines, and opens a decision for each thing the
 * lines need that the facts lack. The answer comes when the check is over.
 */
export const FACTS_CHECK_PATH = `${FACTS_PATH}/check` as const;

/** 409: the facts or the languages changed while they were checked, and nothing was written. */
export const FACTS_CHANGED = 'facts.changed';

export const checkAnswer = z.object({
  opened: count,
  /** Those that were open and are asked no more. */
  settled: count,
  /** All that are open since. */
  open: count,
});

/** GET: how many decisions of a project are open, by their questions. */
export const DECISIONS_PATH = `${PROJECTS_PATH}/:projectId/decisions` as const;
/** GET: a window of the open decisions of one question. */
export const DECISION_ROWS_PATH = `${DECISIONS_PATH}/rows` as const;

/** The widest window of decisions one request reads: `to - from`. */
export const DECISIONS_WINDOW_MAX = 200;

/** The open decisions of one question. */
const decisionGroup = z.object({
  question: decisionQuestion,
  /** Null for a question about the original, which is one for every language. */
  language: z.string().nullable(),
  open: count,
  /** The lines they are about: one that several of them share is counted once. */
  lines: count,
});

export const decisionsAnswer = z.object({
  project: projectSummary,
  /** The version of the facts now; 0 while the project has never had one. */
  factsVersion: count,
  /** The version the last check read: another than the one now says that the facts changed since. */
  checkedVersion: count.nullable(),
  /** When it did. Both are null while no check has read the facts in every language of the project. */
  checkedAt: z.iso.datetime().nullable(),
  /** A question with no open decision is left out. */
  groups: z.array(decisionGroup),
});

/**
 * The open decisions of the question from the place `from` up to `to`, which is not read itself. A
 * window past the last one reads none. For a question of one language, `language` says of which; for
 * one about the original, in which the names of the characters and the translations of the titles
 * are given. Left out, it is the first the project is translated into.
 */
export const rowsQuery = factsQuery
  .extend({ question: decisionQuestion, from: queriedPosition, to: queriedPosition })
  .refine(({ from, to }) => to > from && to - from <= DECISIONS_WINDOW_MAX, {
    path: ['to'],
    error: `A window of decisions ends after it begins and is at most ${DECISIONS_WINDOW_MAX} wide.`,
  });

/** How far the lines of a decision are translated into one language. */
const linesByLanguage = z.object({
  language: z.string(),
  /** Those that have a translated text. */
  translated: count,
  /** Those a human changed last, or the program on his word. */
  byHuman: count,
});

/** Who bears a title in any scene. */
const titleBearer = z.object({
  characterId: z.string(),
  /** As the original writes it. */
  sourceName: z.string(),
  gender: gender.nullable(),
});

/**
 * An open decision with what it is about: a character, a speaker who has no card, a title (a term
 * that names a person), or a scene.
 */
export const decisionRow = z.object({
  id: z.string(),
  question: decisionQuestion,
  /** Null for a question about the original. */
  language: z.string().nullable(),
  /** The lines that say or name what it is about, as the last check found them. */
  lines: count,
  /** Every language of the project for a question about the original; else the decision's own. */
  languages: z.array(linesByLanguage),
  character: z
    .object({
      id: z.string(),
      /** As the original writes it. */
      sourceName: z.string(),
      gender: gender.nullable(),
      isRole: z.boolean(),
      name: z.string().nullable(),
    })
    .optional(),
  /** The speaker as the project's files name him. */
  speaker: z.object({ id: z.string(), designation: z.string() }).optional(),
  term: z
    .object({
      id: z.string(),
      /** As the original writes it. */
      source: z.string(),
      /** Null when no translation is agreed. */
      target: z.string().nullable(),
      /** Each character once, by the names in the original. */
      bearers: z.array(titleBearer),
      /** The genders of the bearers for which the translation has no form of its own. */
      missingForms: z.array(formGender),
    })
    .optional(),
  /** The title is null for a scene without a name of its own: its key names it. */
  scene: z.object({ id: z.string(), key: z.string(), title: z.string().nullable() }).optional(),
});

export const rowsAnswer = z.object({
  /** Those about the most lines first: the places of the window count in this order, from 0. */
  rows: z.array(decisionRow),
  /** How many decisions of the question are open in all. */
  total: count,
});
