import { lineKind } from '../schemas/project/normalized.ts';

// The translator's request writes a line as `3. [dialogue] (speaker: Mira) …`, and a model may
// copy what stands before the line into its text, whole or from the middle on. A kind is read with
// a remark after it too: `[dialogue, goes on from 3]`. A number alone is not taken for the mark: a
// list in a game opens the same way. A new form of the request's rows needs its form here: the
// request's own test compares the two.
const KIND = `\\[(?:${lineKind.options.join('|')})(?:,[^\\]]*)?\\]`;
const SPEAKER = '\\(speaker:[^)]*\\)';
const REQUEST_MARK = new RegExp(
  `^\\s*(?:\\d+\\.\\s*)?(?:${KIND}\\s*(?:${SPEAKER}\\s*)?|${SPEAKER}\\s*)`,
);

/**
 * The mark the translator's request writes before a line, when `text` opens with it; null when it
 * opens with none, or the original opens with the same.
 */
export function requestMark(source: string, text: string): string | null {
  const mark = REQUEST_MARK.exec(text)?.[0].trim();
  return mark === undefined || source.trimStart().startsWith(mark) ? null : mark;
}
