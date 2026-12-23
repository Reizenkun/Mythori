import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type {
  AskedLine,
  ContextLine,
  LineSpan,
  ListedCharacter,
  PromptFacts,
  RequestLine,
  SceneRequest,
} from '../types/translation.ts';
import { namesIn } from './names-in.ts';

/** How many positions of a scene one request goes through. */
export const CHUNK_LINES = 40;
/** How many of them a request goes through when the model failed to answer the whole chunk. */
export const PART_LINES = 10;
/** The most translated lines before the chunk a request shows. */
export const PREVIOUS_LINES = 5;
/** The most lines after the chunk a request shows. */
export const FOLLOWING_LINES = 3;

type LineWithText = RequestLine & { translation: { text: string } };

/**
 * The request for the scene's lines of the span, its chunk. `rows` are the scene's lines by
 * position: the chunk, and as many around it as the request may show. It asks for each open line
 * that has no translation, or one a model changed last.
 */
export function sceneRequest(
  rows: readonly RequestLine[],
  { from, until }: LineSpan,
  names: readonly PromptName[],
  unspoken: PromptFacts['unspoken'],
): SceneRequest {
  const chunk = rows.filter(({ position }) => position >= from && position < until);
  const open = chunk.filter(({ isClosed }) => !isClosed);
  const forModel = open.filter(isLeftToModel);
  const asked = forModel.map(askedLine);
  const kept = open.length - forModel.length;
  if (asked.length === 0) {
    return { asked, kept, prompt: null };
  }
  const before = rows.filter(({ position }) => position < from);
  const previous = before.filter(hasText).slice(-PREVIOUS_LINES);
  const following = rows.filter(({ position }) => position >= until).slice(0, FOLLOWING_LINES);
  const targets = characterTargets(names);
  const shown = (line: RequestLine): ContextLine => ({
    speaker: speakerName(line, targets),
    source: line.source,
  });
  const prompt = {
    characters: [...namesIn(names, chunk).characters, ...unspokenVoices(chunk, unspoken)],
    // A term of a line around the chunk is listed too: the translation shown there uses it.
    glossary: namesIn(names, [...previous, ...chunk, ...following]).glossary,
    previous: previous.map((line) => ({ ...shown(line), translation: line.translation.text })),
    chunk: forModel.map((line, index) => ({ n: index + 1, kind: line.kind, ...shown(line) })),
    following: following.map(shown),
  };
  return { asked, kept, prompt };
}

/** Whether a model may write the line: it never had a translation, or a model changed it last. */
const isLeftToModel = ({ translation }: RequestLine) =>
  translation === null || translation.lastChangedBy === 'model';

const hasText = (line: RequestLine): line is LineWithText => Boolean(line.translation?.text);

const askedLine = (line: RequestLine, index: number): AskedLine => ({
  n: index + 1,
  lineId: line.id,
  position: line.position,
  expected: { seq: line.translation?.seq ?? null, sourceRevision: line.sourceRevision },
});

/**
 * The form of address of each kind of the lines nobody speaks, as a row after the characters. A
 * line whose speaker the files do not name is somebody's: it gets no such row.
 */
export function unspokenVoices(
  lines: readonly RequestLine[],
  forms: PromptFacts['unspoken'],
): ListedCharacter[] {
  const unspoken = lines.filter(({ speakerState }) => speakerState === 'none');
  const kinds = new Set(unspoken.map(({ kind }) => kind));
  return [...kinds].flatMap((kind) => {
    const form = forms[kind];
    return form === undefined
      ? []
      : [{ source: `[${kind}] lines`, target: null, note: `say «${form}» to the reader` }];
  });
}

/** The agreed translation of each character's name, by the name the files give a speaker. */
export function characterTargets(names: readonly PromptName[]): ReadonlyMap<string, string | null> {
  const characters = names.filter(({ kind }) => kind === 'character');
  return new Map(characters.map(({ source, target }) => [source, target]));
}

/** The name the player sees, else the agreed translation of the files' name, else that name. */
export function speakerName(
  { speaker, speakerDisplay }: RequestLine,
  targets: ReadonlyMap<string, string | null>,
): string | null {
  const target = speaker === null ? null : targets.get(speaker);
  // A blank name is none: in the prompt it would be a label that names nobody.
  return [speakerDisplay, target, speaker].find((name) => name?.trim()) ?? null;
}
