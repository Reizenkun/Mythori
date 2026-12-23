import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { names as isNamedIn, namesOf, termsIn } from '../../name-matching/index.ts';
import type {
  ListedCharacter,
  ListedTerm,
  NamesInChunk,
  RequestLine,
} from '../types/translation.ts';

type NamedLine = Pick<RequestLine, 'source' | 'speaker' | 'speakerDisplay'>;

/**
 * The names the lines hold, in the order given. A character is found as the speaker of a line, or
 * by any of its names in a line's text; a term, in a line or in the name a speaker is shown under,
 * and in a script without spaces not only inside a longer name of a character or a longer term.
 */
export function namesIn(names: readonly PromptName[], lines: readonly NamedLine[]): NamesInChunk {
  // A row of the prompt begins with the name: one without it would name nobody.
  const written = names.filter(({ source }) => source.trim() !== '');
  const characters = written.filter(({ kind }) => kind === 'character');
  return {
    characters: charactersIn(characters, lines),
    glossary: glossaryIn(
      written.filter(({ kind }) => kind === 'term'),
      characters.flatMap((character) => namesOf(character)),
      lines,
    ),
  };
}

/**
 * One who is only named gets the shorter note: how a character speaks shows in no line that only
 * names it. With neither a translation nor that note there is nothing to tell of him.
 */
function charactersIn(
  characters: readonly PromptName[],
  lines: readonly NamedLine[],
): ListedCharacter[] {
  const speakers = new Set(lines.map(({ speaker }) => speaker));
  const texts = lines.map(({ source }) => source);
  const named = characters.map((character) => ({ character, ownNames: namesOf(character) }));
  return named.flatMap(({ character, ownNames }) => {
    const { source, target, note, mentionNote } = character;
    if (speakers.has(source)) {
      return [{ source, target, note }];
    }
    const otherNames = () =>
      named.flatMap((other) => (other.character === character ? [] : other.ownNames));
    const isKnown = target !== null || mentionNote !== null;
    return isKnown && isMentioned(ownNames, texts, otherNames)
      ? [{ source, target, note: mentionNote }]
      : [];
  });
}

/**
 * Whether one of the texts names a character by one of its names. The names of all the others are
 * asked for only when a name stands in a text: few do.
 */
function isMentioned(
  ownNames: readonly string[],
  texts: readonly string[],
  otherNames: () => readonly string[],
): boolean {
  const standing = ownNames.filter((name) => texts.some((text) => text.includes(name)));
  if (standing.length === 0) {
    return false;
  }
  const others = otherNames();
  return standing.some((name) => texts.some((text) => isNamedIn(text, name, others)));
}

/**
 * A term without an agreed translation is left out: it tells nothing. A shorter term inside it is
 * not told in its place: its translation is of another thing.
 */
function glossaryIn(
  terms: readonly PromptName[],
  characterNames: readonly string[],
  lines: readonly NamedLine[],
): ListedTerm[] {
  const texts = lines.flatMap(({ source, speakerDisplay }) => [source, speakerDisplay ?? '']);
  return termsIn(texts.join('\n'), terms, characterNames).flatMap(({ source, target, note }) =>
    target === null ? [] : [{ source, target, note }],
  );
}
