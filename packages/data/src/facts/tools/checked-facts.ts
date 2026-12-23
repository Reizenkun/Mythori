import {
  FACT_LIST_LIMIT,
  factName,
  factText,
  gender,
  termKind,
} from '@mythori/shared/schemas/project/facts.ts';
import { languageTag } from '@mythori/shared/schemas/project/languages.ts';
import { lineKind } from '@mythori/shared/schemas/project/normalized.ts';
import { z } from 'zod';
import type { FactIssue, FactsCreated, NewFacts } from '../types/facts.ts';

type FactsRefused = Extract<FactsCreated, { kind: 'refused' }>;

/** What the database has already and the new facts are held against. */
interface StoredFacts {
  /** Those of the new facts' ids that a fact has, of this project or of another. */
  ids: readonly string[];
  /** The project's cards. */
  characters: readonly { id: string; sourceName: string }[];
  /** The voices the project keeps a form of address for: a card's id, or a kind of lines. */
  voices: readonly string[];
}

/** A value no two facts may share, and its place in the new facts. */
interface Named {
  path: string;
  value: string;
}

/** The fields of a card that say what the original tells; the others are a language's. */
export const CARD_ORIGINAL_FIELDS = ['gender', 'description'] as const;
export const CARD_LANGUAGE_FIELDS = ['name', 'manner', 'note'] as const;
/** Those of a term, parted the same way. */
export const TERM_ORIGINAL_FIELDS = ['termKind'] as const;
export const TERM_LANGUAGE_FIELDS = ['target', 'forbidden', 'note'] as const;

const SECOND_ID = 'A fact has this id already.';
const SECOND_CARD = 'A character of this name has a card already.';
const SECOND_FORM = 'A form of address is kept for this voice already.';
const NO_SUCH_CARD = 'The project has no such card of a character.';

// In small letters, as the database gives an id back: two ids are compared as texts.
const factId = z.guid().toLowerCase();

// Strict: a field under a wrong name is refused, or it would be dropped and the fact would lack it
// without a word.
const newFacts = z.strictObject({
  projectId: z.guid(),
  language: languageTag,
  characters: z.array(
    z.strictObject({
      id: factId,
      sourceName: factName,
      aliases: z.array(factName).max(FACT_LIST_LIMIT),
      gender: gender.nullable(),
      description: factText.nullable(),
      name: factName.nullable(),
      manner: factText.nullable(),
      note: factText.nullable(),
      humanFields: z.array(z.enum([...CARD_ORIGINAL_FIELDS, ...CARD_LANGUAGE_FIELDS])),
    }),
  ),
  terms: z.array(
    z.strictObject({
      id: factId,
      source: factText,
      termKind: termKind.nullable(),
      target: factText.nullable(),
      forbidden: z.array(factText).max(FACT_LIST_LIMIT),
      note: factText.nullable(),
      humanFields: z.array(z.enum([...TERM_ORIGINAL_FIELDS, ...TERM_LANGUAGE_FIELDS])),
    }),
  ),
  addresses: z.array(
    z.strictObject({
      id: factId,
      voice: z.union([z.strictObject({ speakerId: factId }), z.strictObject({ lineKind })]),
      form: factText,
      quote: factText.nullable(),
      humanFields: z.array(z.enum(['form'])),
    }),
  ),
}) satisfies z.ZodType<NewFacts>;

/** A copy of the facts, when each value alone is one the program keeps. */
export function checkedFacts(given: NewFacts): { kind: 'taken'; facts: NewFacts } | FactsRefused {
  const read = newFacts.safeParse(given);
  if (!read.success) {
    const issues = read.error.issues.map(({ path, message }) => ({
      path: path.join('.'),
      message,
    }));
    return { kind: 'refused', reason: 'value_refused', issues };
  }
  return { kind: 'taken', facts: read.data };
}

/** Why the facts cannot stand beside each other and beside those there are; null when they can. */
export function refusalBeside(facts: NewFacts, stored: StoredFacts): FactsRefused | null {
  const { characters, terms, addresses } = facts;
  const lists = Object.entries({ characters, terms, addresses });
  const ids = lists.flatMap(([list, given]) =>
    given.map(({ id }, n) => ({ path: `${list}.${n}.id`, value: id })),
  );
  const names = characters.map(({ sourceName }, n) => {
    return { path: `characters.${n}.sourceName`, value: sourceName };
  });
  const voices = addresses.map(({ voice }, n) => {
    const value = 'speakerId' in voice ? voice.speakerId : voice.lineKind;
    return { path: `addresses.${n}.voice`, value };
  });
  const storedNames = stored.characters.map(({ sourceName }) => sourceName);
  const second = [
    ...secondOnes(ids, stored.ids, SECOND_ID),
    ...secondOnes(names, storedNames, SECOND_CARD),
    ...secondOnes(voices, stored.voices, SECOND_FORM),
  ];
  if (second.length > 0) {
    return { kind: 'refused', reason: 'exists', issues: second };
  }
  const cards = new Set([...characters, ...stored.characters].map(({ id }) => id));
  const speakerless = addresses.flatMap(({ voice }, n) => {
    const isKnown = !('speakerId' in voice) || cards.has(voice.speakerId);
    return isKnown ? [] : [{ path: `addresses.${n}.voice.speakerId`, message: NO_SUCH_CARD }];
  });
  return speakerless.length === 0
    ? null
    : { kind: 'refused', reason: 'value_refused', issues: speakerless };
}

/** The given values that are stored, or stand in the list a second time. */
function secondOnes(
  given: readonly Named[],
  stored: readonly string[],
  message: string,
): FactIssue[] {
  const seen = new Set(stored);
  return given.flatMap(({ path, value }) => {
    const isSecond = seen.has(value);
    seen.add(value);
    return isSecond ? [{ path, message }] : [];
  });
}
