import type { LanguagePair } from '../types/typography/typography.ts';
import type { Writing } from '../types/writing/writing.ts';
import { isCjk, writingOf } from '../writing/index.ts';
import { characterBefore, tagStart, WORD_CHARACTER } from './characters.ts';

// Marks of the original's writing that a model carried into the translation:
// 。 and 、 from Japanese, । from Hindi. The full stop and the comma become the
// translation's own; the rest are only named, because nothing tells what each
// should be. The two writings come from the languages' tables (writing/).

/** Whether the mark is the original's alone: every writing shares the ASCII marks, and the translation's language may write the same one (、 in Chinese and in Japanese). */
const isOriginalsOwn = (mark: string, into: Writing) =>
  mark > '\u007f' && !into.punctuation.includes(mark);

/** The letters of the original's scripts the translation's language does not write; null when it writes them all. Latin is every language's for a name. */
function originalsLetters(from: Writing, into: Writing): RegExp | null {
  const scripts = from.scripts.filter((s) => s !== 'Latn' && !into.scripts.includes(s));
  if (scripts.length === 0) return null;
  return new RegExp(`[${scripts.map((s) => `\\p{scx=${s}}`).join('')}]`, 'u');
}

/**
 * Where a sentence needs no full stop more: after a mark that ends it, or a
 * sign the end mark leaves as it stands (end-mark.ts): an ellipsis, a dash, a
 * comma, a tilde, a note, a heart. A sign read out as a word (50%) is none of them.
 */
const HAS_ITS_END =
  /[\p{Sentence_Terminal}…‥\p{Pd}~～*,:;，：；、،؛]|\ufe0e|\ufe0f|(?=[\u2190-\u21ff\u2300-\u2bff\u{1f000}-\u{1faff}])\p{S}/u;

const isBlank = (ch: string | undefined) => ch === ' ' || ch === '\t';

/** Where the text before `end` stops, the spaces and whole tags after it passed over; no further back than `from`. */
function textEnd(text: string, end: number, from: number): number {
  let at = end;
  while (at > from) {
    const tag = tagStart(text, at);
    if (tag !== null && tag >= from) at = tag;
    else if (isBlank(text[at - 1])) at--;
    else break;
  }
  return at;
}

/**
 * Puts another text in place of each `mark` and of the spaces before it. `put`
 * is given the character before them, tags passed over, and the one after the
 * mark ('' at an end of the text), and answers null where the mark stays. No
 * regular expression looks for the spaces: the line is read by index, and never
 * back past the mark before.
 */
function replaceMark(
  text: string,
  mark: string,
  put: (before: string, after: string) => string | null,
): string {
  let out = '';
  let done = 0;
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + mark.length)) {
    let start = at;
    while (start > done && isBlank(text[start - 1])) start--;
    const next = at + mark.length;
    const before = characterBefore(text, textEnd(text, start, done));
    const own = put(before, [...text.slice(next, next + 2)][0] ?? '');
    if (own === null) continue;
    out += text.slice(done, start) + own;
    done = next;
  }
  return out + text.slice(done);
}

/**
 * The translation with its own full stop and comma in place of the original's.
 * A full stop after a mark that ends the sentence («...。») is taken out. A mark
 * after a letter of the original's writing belongs to text kept in the
 * original's language, and stays.
 */
export function withoutSourceMarks(text: string, pair: LanguagePair): string {
  const from = writingOf(pair.source);
  const into = writingOf(pair.target);
  const letters = originalsLetters(from, into);
  const isKept = (before: string) => WORD_CHARACTER.test(before) && letters?.test(before) === true;
  const gap = (after: string) => (WORD_CHARACTER.test(after) && !isCjk(into) ? ' ' : '');
  // An ellipsis right after a full stop would join it: one run of dots on the next pass.
  const gapAfterStop = (after: string) =>
    (after === '.' || after === '…') && !isCjk(into) ? ' ' : gap(after);
  let own = text;
  // A writing that ends a sentence with no mark has nothing to put in its place.
  if (isOriginalsOwn(from.fullStop, into) && into.fullStop !== '')
    own = replaceMark(own, from.fullStop, (before, after) => {
      if (isKept(before)) return null;
      return (HAS_ITS_END.test(before) ? '' : into.fullStop) + gapAfterStop(after);
    });
  if (isOriginalsOwn(from.comma, into))
    own = replaceMark(own, from.comma, (before, after) =>
      isKept(before) ? null : into.comma + gap(after),
    );
  return own;
}

/** The marks of the original's writing the text holds, each once; '' when it holds none. */
export function sourceMarksLeft(text: string, pair: LanguagePair): string {
  const { punctuation } = writingOf(pair.source);
  const into = writingOf(pair.target);
  return [...new Set(text)]
    .filter((ch) => punctuation.includes(ch) && isOriginalsOwn(ch, into))
    .join('');
}
