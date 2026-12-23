import { z } from 'zod';

const NULL_CHARACTER = '\u0000';

/**
 * A text PostgreSQL keeps as it is sent: it stores no null character, and puts U+FFFD in place of
 * a lone half of a surrogate pair, so a stored text would differ without a word.
 */
export const storableText = z
  .string()
  .refine((text) => !text.includes(NULL_CHARACTER) && text.isWellFormed(), {
    error: 'A text holds no null character and no lone half of a surrogate pair.',
  });

/** Where a project's text comes from: a game unpacked by an adapter, or files its developer gave. */
export const projectKind = z.enum(['game_extraction', 'developer_files']);

/** Whether a line has a speaker: a named one, none, or the files do not tell. */
export const speakerState = z.enum(['named', 'none', 'not_in_files']);

/** Who made a change. `on_human_word`: the program made it, because a human asked. */
export const changedBy = z.enum(['model', 'human', 'on_human_word']);

/** How a line's place in an utterance is known: from the adapter, or worked out from the text. */
export const utteranceOrigin = z.enum(['adapter', 'derived']);

/** How a place where the game shows text is known: from the adapter, or from the kind of its lines. */
export const placeOrigin = z.enum(['adapter', 'line_kind']);

/** How a step from one scene to another is known: from the adapter, or a human drew it. */
export const edgeOrigin = z.enum(['adapter', 'human']);

/** The most text a place takes; null where the number is not known. */
const placeCapacity = z.strictObject({
  unit: z.enum(['glyphs', 'bytes']),
  perMessage: z.number().int().positive().nullable(),
  /** In one record of the game's log of what was said. */
  perLogRecord: z.number().int().positive().nullable(),
});

/**
 * The engine's rules for the text of one place. A rule left out is not known. Strict: a rule
 * under a wrong name is refused, or it would be dropped and nobody would keep to it.
 */
export const placeRules = z.strictObject({
  forbiddenCharacters: z.array(storableText).optional(),
  /** Characters a text may hold, but not begin with. */
  forbiddenFirstCharacters: z.array(storableText).optional(),
  /** What the engine takes a digit at the start of a text for; null when nothing of its own. */
  leadingDigitMeaning: storableText.nullable().optional(),
  nameMayHoldSpace: z.boolean().optional(),
  capacity: placeCapacity.optional(),
  /** How the engine joins the parts of an utterance cut into lines; null when it joins none. */
  joinRule: storableText.nullable().optional(),
});
