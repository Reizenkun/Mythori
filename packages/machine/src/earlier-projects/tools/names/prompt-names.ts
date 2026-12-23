import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { StoredTerm } from '../../types/card-names.ts';
import type { EarlierCharacter, EarlierRows } from '../../types/earlier.ts';
import type { MappedNames } from '../../types/earlier-read.ts';
import { cardNameOf, withCardNames } from './card-names.ts';
import {
  aliasesOf,
  cardTexts,
  isBlank,
  lockedFieldsOf,
  otherNamesOf,
  termsWithSource,
  textOrNull,
} from './stored-names.ts';

const GENDER_WORDS: ReadonlyMap<string, string> = new Map([
  ['m', 'male'],
  ['f', 'female'],
  ['other', 'non-binary'],
]);
const GENDER_NEVER_SHOWN =
  'the game never shows their gender: word every line so that no form shows one';

type Notes = Pick<PromptName, 'note' | 'mentionNote'>;

interface NamesOfProject {
  /** Not checked yet: the file may hold what the schema of the names does not take. */
  names: unknown;
  mapped: MappedNames;
}

/**
 * Makes the names a translator's prompt lists from the rows of the file: the characters, then the
 * terms, which write a character's name as its card does.
 */
export function promptNamesOf(rows: EarlierRows): NamesOfProject {
  const { characters, glossary } = rows;
  const cards = characters.flatMap(
    (character) => cardNameOf({ ...character, aliases: aliasesOf(character) }) ?? [],
  );
  const withSource = termsWithSource(glossary);
  const terms = withCardNames(withSource, cards);
  return {
    names: [...characters.map(nameOfCharacter), ...terms.map(nameOfTerm)],
    mapped: {
      characters: characters.length,
      terms: terms.length,
      termsWithoutSource: glossary.length - withSource.length,
      termsWithOtherName: withSource.length - terms.length,
    },
  };
}

function nameOfCharacter(character: EarlierCharacter): object {
  return {
    kind: 'character',
    source: character.id,
    aliases: otherNamesOf(character),
    target: textOrNull(character.nameTarget),
    ...notesOf(character),
  };
}

/**
 * What the translator is told of a character beside the name: where a line is the character's own,
 * and where the lines only name it. How it speaks shows in no such line, and its notes for the
 * translator are told there only when a person locked them. Null when there is nothing.
 */
function notesOf(character: EarlierCharacter): Notes {
  const locked = lockedFieldsOf(character);
  const texts = cardTexts(character, locked);
  const word = genderWord(character.gender, locked.includes('gender'));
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

function nameOfTerm({ source, target, note, locked }: StoredTerm): object {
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
