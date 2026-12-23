// What stands at one place of a line. The rules of the marks read a line by
// index, a character or a tag at a time: a regular expression with a repeat
// over a whole line can take minutes on a long run of spaces or tags.

const TAG_BRACKETS: [string, string][] = [
  ['<', '>'],
  ['[', ']'],
  ['⟦', '⟧'],
  ['{', '}'],
];

/**
 * What a word is read from: a letter, a digit, a sign that joins one (a Hindi
 * or a Thai word ends in such a sign), or a sign that is read out as a word
 * (50%, 30°, 5 €, 18+). The two that choose how a symbol is drawn (♥︎, ♥️) belong to no word.
 */
export const WORD_CHARACTER = /(?![\ufe0e\ufe0f])[\p{L}\p{M}\p{N}\p{Sc}%‰٪％°℃℉№©®™+＋]/u;

/** The character that ends at `end`, one outside the basic plane read whole; '' at the start of the text. */
export const characterBefore = (text: string, end: number) =>
  [...text.slice(Math.max(0, end - 2), end)].at(-1) ?? '';

/** The character that starts at `at`, read whole; '' at the end of the text. */
export const characterAt = (text: string, at: number) => [...text.slice(at, at + 2)][0] ?? '';

/**
 * Where the tag that ends at `end` starts: <…>, […], ⟦…⟧ or {…} with none of
 * its own brackets inside; null when no tag ends there. The nearest of the two
 * brackets decides, so a run of closing ones is not read to its start for each.
 */
export function tagStart(text: string, end: number): number | null {
  const brackets = TAG_BRACKETS.find(([, close]) => close === text[end - 1]);
  if (brackets === undefined) return null;
  const [open, close] = brackets;
  for (let at = end - 2; at >= 0; at--) {
    if (text[at] === open) return at;
    if (text[at] === close) return null;
  }
  return null;
}

/** Where the tag that starts at `start` ends, told as tagStart tells it; null when none starts there. */
export function tagEnd(text: string, start: number): number | null {
  const brackets = TAG_BRACKETS.find(([open]) => open === text[start]);
  if (brackets === undefined) return null;
  const [open, close] = brackets;
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] === close) return at + 1;
    if (text[at] === open) return null;
  }
  return null;
}
