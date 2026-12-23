import type { CardTexts, StoredTerm } from '../../types/card-names.ts';
import type { EarlierCharacter, EarlierRows, EarlierTerm } from '../../types/earlier.ts';
import { isObject, otherForm, storedObject, storedTexts } from '../stored-json.ts';
import { cardNameOf, withCardNames } from './card-names.ts';

const CHARACTERS_TABLE = 'app_characters';
const GLOSSARY_TABLE = 'app_glossary';

const LETTER = /\p{L}/u;

interface TermsBesideCards {
  terms: StoredTerm[];
  /** Left out, because they do not say what they translate. */
  termsWithoutSource: number;
  /** Left out, because a character's name stands in them otherwise than on its card. */
  termsWithOtherName: number;
}

/**
 * The names a character has beside its own, each once. A name with no letter, such as "???", is
 * how the game hides a speaker: it names nobody.
 */
export function otherNamesOf(character: EarlierCharacter): string[] {
  const otherNames = new Set(aliasesOf(character));
  otherNames.delete(character.id);
  return [...otherNames].filter((name) => LETTER.test(name));
}

/** The fields of a card that are a person's word, by the names the file has for them. */
export function lockedFieldsOf({ rowNumber, lockedFields }: EarlierCharacter): string[] {
  const stored = { table: CHARACTERS_TABLE, column: 'locked_fields', id: rowNumber };
  return storedTexts(lockedFields, stored);
}

/**
 * The texts of a character's card, empty where it has none. What a person wrote and locked stands
 * over the description a model made of all the scenes, an empty text too.
 */
export function cardTexts(
  { rowNumber, profile }: EarlierCharacter,
  locked: readonly string[],
): CardTexts {
  const stored = { table: CHARACTERS_TABLE, column: 'profile', id: rowNumber };
  const written = storedObject(profile, stored);
  const { described = {} } = written;
  if (!isObject(described)) {
    throw otherForm(stored);
  }
  const textOf = (field: keyof CardTexts): string => {
    const [byPerson, byModel] = [written[field], described[field]];
    if (!isTextOrAbsent(byPerson) || !isTextOrAbsent(byModel)) {
      throw otherForm(stored);
    }
    const lockedText = locked.includes(field) ? byPerson : undefined;
    return lockedText ?? byModel ?? '';
  };
  return {
    speechStyle: textOf('speechStyle'),
    personality: textOf('personality'),
    translationNotes: textOf('translationNotes'),
  };
}

/** The glossary's terms that say what they translate, a character's name in them as on its card. */
export function termsBesideCards({
  characters,
  glossary,
}: Pick<EarlierRows, 'characters' | 'glossary'>): TermsBesideCards {
  const cards = characters.flatMap(
    (character) => cardNameOf({ ...character, aliases: aliasesOf(character) }) ?? [],
  );
  const withSource = glossary.filter(({ source }) => !isBlank(source));
  const terms = withCardNames(withSource.map(withForbidden), cards);
  return {
    terms,
    termsWithoutSource: glossary.length - withSource.length,
    termsWithOtherName: withSource.length - terms.length,
  };
}

export function textOrNull(text: string | null): string | null {
  return text === null || isBlank(text) ? null : text;
}

export function isBlank(text: string): boolean {
  return text.trim() === '';
}

function aliasesOf({ rowNumber, aliases }: EarlierCharacter): string[] {
  return storedTexts(aliases, { table: CHARACTERS_TABLE, column: 'aliases', id: rowNumber });
}

function withForbidden({ forbidden, ...term }: EarlierTerm): StoredTerm {
  const stored = { table: GLOSSARY_TABLE, column: 'forbidden', id: term.id };
  return { ...term, forbidden: storedTexts(forbidden, stored) };
}

function isTextOrAbsent(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}
