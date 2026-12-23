import { z } from 'zod';

const NULL_CHARACTER = '\u0000';

/**
 * A text PostgreSQL keeps as it is sent. A text column keeps no null character, and a lone half of
 * a surrogate pair would reach it as another character, U+FFFD, without a word. A `jsonb` column
 * refuses both.
 */
export const storableText = z
  .string()
  .refine((text) => !text.includes(NULL_CHARACTER) && text.isWellFormed(), {
    error: 'A text holds no null character and no lone half of a surrogate pair.',
  });

/**
 * The longest key. It takes at most 1,500 bytes in UTF-8, and PostgreSQL holds a row of an index to
 * 2,704. So one such key fits a row beside ids and numbers, and two of the longest do not.
 */
export const KEY_MAX_CHARACTERS = 500;

/** A text that names a thing in its project and stands in an index: a key, a place, a speaker. */
export const keyText = storableText.min(1).max(KEY_MAX_CHARACTERS);

/** The longest translation of a line. */
export const TRANSLATION_MAX_CHARACTERS = 100_000;

/** A translation of a line as the program keeps it, whoever wrote it. */
export const translationText = storableText
  .max(TRANSLATION_MAX_CHARACTERS)
  .refine((text) => text.trim() !== '', { error: 'A translation is not blank.' });

/** Where a project's text comes from: a game unpacked by an adapter, or files its developer gave. */
export const projectKind = z.enum(['game_extraction', 'developer_files']);

/** Whether a line has a speaker: a named one, none, or the files do not tell. */
export const speakerState = z.enum(['named', 'none', 'not_in_files']);

/**
 * Who made a change. `on_human_word`: the program made it, because a human asked for it or
 * accepted what the check proposed.
 */
export const changedBy = z.enum(['model', 'human', 'on_human_word']);

/** How a line's place in an utterance is known: from the adapter, or worked out from the text. */
export const utteranceOrigin = z.enum(['adapter', 'derived']);

/**
 * How a place puts the parts of an utterance together: one right after another, so the later part
 * brings the space between them, or with a separator of the engine's own.
 */
export const joinRule = z.enum(['nothing', 'separator']);

/** How a place where the game shows text is known: from the adapter, or from the kind of its lines. */
export const placeOrigin = z.enum(['adapter', 'line_kind']);

/** Whose row a step between two scenes is: the adapter's finding, or a human's answer about the two scenes. */
export const edgeOrigin = z.enum(['adapter', 'human']);

/** A human's answer about a step: it is there, it is not, or he does not know. */
export const edgeAnswer = z.enum(['confirmed', 'rejected', 'not_known']);

/** One code point: a sequence the engine reads, such as a tag's opening, is markup and no rule here. */
const oneCharacter = storableText.refine((text) => [...text].length === 1, {
  error: 'A character in a rule is exactly one code point.',
});

/** The most a place takes in one measure; null when the engine sets no such limit. */
const capacityLimit = z.number().int().positive().nullable().optional();

const capacity = z.strictObject({
  glyphs: capacityLimit,
  /** In the encoding the adapter writes the place's text in. */
  bytes: capacityLimit,
});

/**
 * The engine's rules for the text of one place. What is left out, at any level, nobody has
 * established. A null or an empty list is established: there is no such rule. Strict: a rule under
 * a wrong name is refused, or it would be dropped and nobody would keep to it.
 */
export const placeRules = z.strictObject({
  forbiddenCharacters: z.array(oneCharacter).optional(),
  /** Characters a text may hold, but not begin with. */
  forbiddenFirstCharacters: z.array(oneCharacter).optional(),
  /** What the engine takes a digit at the start of a text for; null when nothing of its own. */
  leadingDigitMeaning: storableText.min(1).nullable().optional(),
  nameMayHoldSpace: z.boolean().optional(),
  capacity: z
    .strictObject({
      perMessage: capacity.optional(),
      /** In one record of the game's log of what was said. */
      perLogRecord: capacity.optional(),
    })
    .optional(),
  /**
   * What code writes in place of a character the engine would misread: anywhere in a text, or only
   * when the text begins with it. The first entry that fits a character is the one used.
   */
  replacements: z
    .array(
      z
        .strictObject({
          character: oneCharacter,
          replacement: oneCharacter,
          where: z.enum(['anywhere', 'first']),
        })
        .refine(({ character, replacement }) => character !== replacement, {
          error: 'A character is not replaced by itself.',
        }),
    )
    .optional(),
  /** How the engine joins the parts of an utterance cut into lines; null when it joins none. */
  joinRule: storableText.min(1).nullable().optional(),
});

/** The rules of a project's places, each under the place's name. */
export const rulesByPlace = z.record(storableText.min(1), placeRules);
