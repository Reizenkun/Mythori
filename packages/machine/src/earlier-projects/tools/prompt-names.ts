import type { EarlierCharacter, EarlierRows, EarlierTerm } from '../types/earlier.ts';
import type { MappedNames } from '../types/earlier-read.ts';
import { otherForm, storedObject, storedTexts } from './stored-json.ts';

const CHARACTERS_TABLE = 'app_characters';
const GENDER_FIELD = 'gender';

const LETTER = /\p{L}/u;

const GENDER_WORDS: ReadonlyMap<string, string> = new Map([
  ['m', 'male'],
  ['f', 'female'],
  ['other', 'non-binary'],
]);
const GENDER_NEVER_SHOWN =
  'the game never shows their gender: word every line so that no form shows one';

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
    note: noteOf(character),
  };
}

/** What the translator is told of a character beside the name; null when there is nothing. */
function noteOf(character: EarlierCharacter): string | null {
  const stored = { table: CHARACTERS_TABLE, column: 'profile', id: character.rowNumber };
  const { speechStyle = '', translationNotes = '' } = storedObject(character.profile, stored);
  if (typeof speechStyle !== 'string' || typeof translationNotes !== 'string') {
    throw otherForm(stored);
  }
  const parts = [genderOf(character), speechStyle, translationNotes];
  return textOrNull(parts.filter((part) => !isBlank(part)).join('; '));
}

function genderOf({ rowNumber, gender, lockedFields }: EarlierCharacter): string {
  const stored = { table: CHARACTERS_TABLE, column: 'locked_fields', id: rowNumber };
  const isPersonsWord = storedTexts(lockedFields, stored).includes(GENDER_FIELD);
  // A person who left the gender empty and vouched for it said that the game does not show it.
  const withoutGender = isPersonsWord ? GENDER_NEVER_SHOWN : '';
  return gender === null ? withoutGender : (GENDER_WORDS.get(gender) ?? '');
}

function nameOfTerm({ source, target, note, locked }: EarlierTerm): object {
  return {
    kind: 'term',
    source,
    aliases: [],
    target: textOrNull(target),
    // The note of a term nobody touched is a model's description of it, not a rule.
    note: locked === 1 ? textOrNull(note) : null,
  };
}

function textOrNull(text: string | null): string | null {
  return text === null || isBlank(text) ? null : text;
}

function isBlank(text: string): boolean {
  return text.trim() === '';
}
