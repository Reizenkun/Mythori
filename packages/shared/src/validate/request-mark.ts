import { lineKind } from '../schemas/project/normalized.ts';
import { KEY_MAX_CHARACTERS } from '../schemas/project/projects.ts';

// The translator's request writes a line as `3. [dialogue] (speaker: Mira) …`, and a model may
// copy what stands before the line into its text, whole or from the middle on, and into a later
// line of the text when it answers two numbers in one. A number alone is not taken for the mark: a
// list in a game opens the same way. A new form of the request's rows needs its form here: the
// request's own test compares the two.
const LINE_BREAK = '\\r\\n\\u0085\\u2028\\u2029';
const SPACES = `[^\\S${LINE_BREAK}]*`;

/**
 * The pattern of a line's kind as a request writes it, with a remark after it too:
 * `[dialogue, goes on from 3]`.
 */
export const KIND_BRACKET = `\\[(?:${lineKind.options.join('|')})(?:,[^\\[\\]${LINE_BREAK}]*)?\\]`;

// A space and the longest name, read up to its first closing bracket: `(speaker: Mira (young)`.
// The limit keeps the time of a text full of labels that do not close.
const SPEAKER = `\\(speaker:[^)${LINE_BREAK}]{0,${KEY_MAX_CHARACTERS + 1}}\\)`;

// Read only through `match` and `matchAll`: `exec` and `test` would leave in the pattern the place
// where they stopped, and the next call would begin there.
const KINDS = new RegExp(KIND_BRACKET, 'gu');
const SPEAKERS = new RegExp(SPEAKER, 'gu');
/**
 * A mark where a line of the text starts, with no letter before it. Its groups are its pieces. The
 * line break is left out of it: `trim` takes every one off but U+0085.
 */
const MARKS = new RegExp(
  `(?<=^|[${LINE_BREAK}])[^\\p{L}${LINE_BREAK}]*(?:(${KIND_BRACKET})${SPACES}(${SPEAKER})?|(${SPEAKER}))`,
  'gu',
);

/**
 * The first mark of the translator's request that a line of `text` starts with; null when there is
 * none. A kind or a speaker's label the original holds, wherever it stands there, is the game's
 * own and no mark.
 */
export function requestMark(source: string, text: string): string | null {
  const marks = [...text.matchAll(MARKS)];
  if (marks.length === 0) {
    return null;
  }
  const own = new Set([...(source.match(KINDS) ?? []), ...(source.match(SPEAKERS) ?? [])]);
  // A group that found nothing is undefined, whatever its type says.
  const isCopied = (piece: string) => piece !== undefined && !own.has(piece);
  const copied = marks.find(([, ...pieces]) => pieces.some(isCopied));
  return copied === undefined ? null : copied[0].trim();
}
