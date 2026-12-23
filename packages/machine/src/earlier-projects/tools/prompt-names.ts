import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { EarlierCharacter, EarlierRows, EarlierTerm } from '../types/earlier.ts';
import type { MappedNames } from '../types/earlier-read.ts';
import { isObject, otherForm, storedObject, storedTexts } from './stored-json.ts';

const CHARACTERS_TABLE = 'app_characters';

const LETTER = /\p{L}/u;

const GENDER_WORDS: ReadonlyMap<string, string> = new Map([
  ['m', 'male'],
  ['f', 'female'],
  ['other', 'non-binary'],
]);
const GENDER_NEVER_SHOWN =
  'the game never shows their gender: word every line so that no form shows one';

/** What a card tells the translator in words. */
type CardField = 'speechStyle' | 'translationNotes';

type Notes = Pick<PromptName, 'note' | 'mentionNote'>;

interface NamesOfProject {
  /** Not checked yet: the file may hold what the schema of the names does not take. */
  names: unknown;
  mapped: MappedNames;
}

/** Makes the names a translator's prompt lists from the rows of the file: the characters, then the terms. */
export function promptNamesOf({ characters, glossary }: EarlierRows): NamesOfProject {
  const terms = glossary.filter(({ source }) => !isBlank(source));
  return {
    names: [...characters.map(nameOfCharacter), ...terms.map(nameOfTerm)],
    mapped: {
      characters: characters.length,
      terms: terms.length,
      termsWithoutSource: glossary.length - terms.length,
    },
  };
}

function nameOfCharacter(character: EarlierCharacter): object {
  const { rowNumber, id, nameTarget } = character;
  const stored = { table: CHARACTERS_TABLE, column: 'aliases', id: rowNumber };
  const otherNames = new Set(storedTexts(character.aliases, stored));
  otherNames.delete(id);
  return {
    kind: 'character',
    source: id,
    // A name with no letter, such as "???", is how the game hides a speaker: it names nobody.
    aliases: [...otherNames].filter((name) => LETTER.test(name)),
    target: textOrNull(nameTarget),
    ...notesOf(character),
  };
}

/**
 * What the translator is told of a character beside the name: where a line is the character's own,
 * and where the lines only name it. How it speaks shows in no such line, and its notes for the
 * translator are told there only when a person locked them. Null when there is nothing.
 */
function notesOf({ rowNumber, gender, profile, lockedFields }: EarlierCharacter): Notes {
  const ofLocked = { table: CHARACTERS_TABLE, column: 'locked_fields', id: rowNumber };
  const locked = storedTexts(lockedFields, ofLocked);
  const texts = cardTexts(profile, locked, rowNumber);
  const word = genderWord(gender, locked.includes('gender'));
  const lockedNotes = locked.includes('translationNotes') ? texts.translationNotes : '';
  return {
    note: joined([word, texts.speechStyle, texts.translationNotes]),
    mentionNote: joined([word, lockedNotes]),
  };
}

function genderWord(gender: string | null, isLocked: boolean): string {
  if (gender === null) {
    // A person who left the gender empty and locked it said that the game does not show it.
    return isLocked ? GENDER_NEVER_SHOWN : '';
  }
  return GENDER_WORDS.get(gender) ?? '';
}

/**
 * Two texts of a character's card, empty where it has none. What a person wrote and locked stands
 * over the description a model made of all the scenes, an empty text too.
 */
function cardTexts(
  profile: string,
  locked: readonly string[],
  rowNumber: number,
): Record<CardField, string> {
  const stored = { table: CHARACTERS_TABLE, column: 'profile', id: rowNumber };
  const written = storedObject(profile, stored);
  const { described = {} } = written;
  if (!isObject(described)) {
    throw otherForm(stored);
  }
  const textOf = (field: CardField): string => {
    const [byPerson, byModel] = [written[field], described[field]];
    if (!isTextOrAbsent(byPerson) || !isTextOrAbsent(byModel)) {
      throw otherForm(stored);
    }
    const lockedText = locked.includes(field) ? byPerson : undefined;
    return lockedText ?? byModel ?? '';
  };
  return { speechStyle: textOf('speechStyle'), translationNotes: textOf('translationNotes') };
}

function isTextOrAbsent(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function nameOfTerm({ source, target, note, locked }: EarlierTerm): object {
  return {
    kind: 'term',
    source,
    aliases: [],
    target: textOrNull(target),
    // The note of a term nobody touched is a model's description of it, not a rule.
    note: locked === 1 ? textOrNull(note) : null,
    mentionNote: null,
  };
}

function joined(parts: readonly string[]): string | null {
  return textOrNull(parts.filter((part) => !isBlank(part)).join('; '));
}

function textOrNull(text: string | null): string | null {
  return text === null || isBlank(text) ? null : text;
}

function isBlank(text: string): boolean {
  return text.trim() === '';
}
