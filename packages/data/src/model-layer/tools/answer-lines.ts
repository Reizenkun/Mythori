import {
  type TranslationChunkOutput,
  translatedItem,
} from '@mythori/shared/schemas/translation.ts';

// The lines of a chunk's answer that the strict reader gave up on
// (classify-error.ts: one lost comma and the whole answer is not JSON).
// glm-5.3 answered a 40-line chunk so about one time in nine (24 of 209 first
// answers, 2026-11-11), and the whole request was sent and paid for again.
// Five such answers kept whole all held every line of their translation: what
// was lost was punctuation between two fields, most often the comma and quote
// before "mergeWithNext" after a text that itself ends in a comma. Read line
// by line, four of the five give all 40 lines and one gives 39: a line whose
// number was lost is left out, and the chunk's own check asks for it alone.
//
// A line is taken only when its number and its whole text are certain: a
// text whose quote the model did not escape ends nobody knows where, so that
// line is left out too. Nothing here guesses a text.

/**
 * One line of an answer: its number, its text as a JSON string, then what may
 * stand between the text and the closing brace: the field for a sentence that
 * goes on in the next line, with or without the comma and quote before it, or
 * the start of a field that was never written.
 *
 * Every run of optional space after the text stands before a sign that must
 * be there. Three such runs stood side by side, every split of a long run
 * between them was tried, and a line without its brace followed by 4,000
 * spaces took 8 seconds.
 *
 * The brace ends the line only where what follows can follow an item: a
 * comma, a bracket, a brace, a backtick (inline code or a code fence), a
 * fence of three tildes, or the end. A text often holds a tilde or two, and
 * they make no fence. A quote the model did not escape right before a brace
 * inside the text (`Use "} here.`) made that brace the end, and the text was
 * read short.
 */
const LINE =
  /\{\s*"n"\s*:\s*(\d+)\s*,\s*"text"\s*:\s*("(?:[^"\\]|\\.)*")\s*(?:(?:,\s*)?"?mergeWithNext"\s*:\s*(true|false)\s*)?(?:,\s*"\s*)?\}(?=\s*(?:[,\]{}`]|~~~|$))/g;

/** The text a JSON string holds, or null when it is no JSON string after all (a raw line break in it, a broken escape). */
function textOf(literal: string): string | null {
  try {
    return JSON.parse(literal) as string;
  } catch {
    return null;
  }
}

/** The lines `raw` holds, each read by itself; null when it holds none. */
export function linesRead(raw: string | undefined): TranslationChunkOutput | null {
  const items: TranslationChunkOutput['items'] = [];
  for (const [, n, literal, merges] of (raw ?? '').matchAll(LINE)) {
    if (literal === undefined) continue;
    const text = textOf(literal);
    if (text === null) continue;
    // A number no line has (0, or more digits than a number holds) loses that line only, as a lost number does.
    const item = translatedItem.safeParse({
      n: Number(n),
      text,
      ...(merges === undefined ? {} : { mergeWithNext: merges === 'true' }),
    });
    if (item.success) items.push(item.data);
  }
  if (items.length === 0) return null;
  return { items };
}
