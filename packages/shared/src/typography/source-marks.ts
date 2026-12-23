import type { LanguagePair } from '../types/typography/typography.ts';
import { isCjk, type Writing, writingOf } from '../writing/index.ts';
import { CLOSING_MARK, characterBefore, WORD_CHARACTER } from './end-mark.ts';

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
 * Puts another text in place of each `mark` and of the spaces before it. `put`
 * is given the characters around them ('' at an end of the text) and answers
 * null where the mark stays. Every character is read once: no regular
 * expression looks for the spaces.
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
    while (start > done && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--;
    const next = at + mark.length;
    const own = put(characterBefore(text, start), [...text.slice(next, next + 2)][0] ?? '');
    if (own === null) continue;
    out += text.slice(done, start) + own;
    done = next;
  }
  return out + text.slice(done);
}

/**
 * The translation with its own full stop and comma in place of the original's.
 * A full stop after another mark («...。») is taken out: the sentence has its
 * end already. A mark after a letter of the original's writing belongs to text
 * kept in the original's language, and stays.
 */
export function withoutSourceMarks(text: string, pair: LanguagePair): string {
  const from = writingOf(pair.source);
  const into = writingOf(pair.target);
  const letters = originalsLetters(from, into);
  const isKept = (before: string) => WORD_CHARACTER.test(before) && letters?.test(before) === true;
  const gap = (after: string) => (WORD_CHARACTER.test(after) && !isCjk(into) ? ' ' : '');
  let own = text;
  // A writing that ends a sentence with no mark has nothing to put in its place.
  if (isOriginalsOwn(from.fullStop, into) && into.fullStop !== '')
    own = replaceMark(own, from.fullStop, (before, after) => {
      if (isKept(before)) return null;
      const isEnd = before === '' || WORD_CHARACTER.test(before) || CLOSING_MARK.test(before);
      return isEnd ? into.fullStop + gap(after) : '';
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
