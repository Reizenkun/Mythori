import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { NamesInChunk, RequestLine } from '../types/translation.ts';

type NamedLine = Pick<RequestLine, 'source' | 'speaker' | 'speakerDisplay'>;

/**
 * The names the lines hold, in the order given. A character is found as the speaker of a line, or
 * by any of its names in a line's text. One who is only named gets the shorter note: how a
 * character speaks shows in no line that only names it. A term is found by its text in a line or
 * in the name a speaker is shown under. A name is found wherever its characters stand, inside a
 * longer word too: not every language parts its words. A term without an agreed translation is
 * left out: it tells nothing.
 */
export function namesIn(names: readonly PromptName[], lines: readonly NamedLine[]): NamesInChunk {
  const speakers = new Set(lines.map(({ speaker }) => speaker));
  const texts = lines.map(({ source }) => source);
  const textsAndSpeakers = [...texts, ...lines.map(({ speakerDisplay }) => speakerDisplay ?? '')];
  const found: NamesInChunk = { characters: [], glossary: [] };
  for (const { kind, source, aliases, target, note, mentionNote } of names) {
    // A row of the prompt begins with the name: one without it would name nobody.
    if (isBlank(source)) {
      continue;
    }
    if (kind === 'term') {
      if (target !== null && isInAny(textsAndSpeakers, source)) {
        found.glossary.push({ source, target, note });
      }
      continue;
    }
    if (speakers.has(source)) {
      found.characters.push({ source, target, note });
    } else if ([source, ...aliases].some((name) => isInAny(texts, name))) {
      found.characters.push({ source, target, note: mentionNote });
    }
  }
  return found;
}

/** Whether one of the texts holds the name. A blank name is in none, or it would be in nearly all. */
const isInAny = (texts: readonly string[], name: string) =>
  !isBlank(name) && texts.some((text) => text.includes(name));

const isBlank = (name: string) => name.trim() === '';
