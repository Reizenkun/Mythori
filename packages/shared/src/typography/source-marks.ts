import type { LanguagePair } from '../types/typography/typography.ts';
import type { Writing } from '../types/writing/writing.ts';
import { isCjk, writingOf } from '../writing/index.ts';
import { characterAt, characterBefore, tagEnd, tagStart, WORD_CHARACTER } from './characters.ts';
import { isApostrophe, quoteRoles, roleIn } from './quote-marks.ts';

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

/** What starts a piece of text besides a word and a quote: an opening bracket, a dash, ¿ and ¡. */
const STARTS_TEXT = /[\p{Ps}\p{Pd}¿¡]/u;
/** The sign an engine's code begins with (%K): no word starts with it. */
const CODE_SIGN = '%';
/** A tag that ends the row, by the names engines give it: a space before it would hang at the row's end. */
const ROW_BREAK = /^.(?:br|cr|lr|nl?|np|p|r)\s*\/?.$/iu;

type Roles = ReturnType<typeof quoteRoles>;

/** Where the tags that start at `start` end; null when one of them ends the row. */
function pastTags(text: string, start: number): number | null {
  let at = start;
  for (let end = tagEnd(text, at); end !== null; end = tagEnd(text, at)) {
    if (ROW_BREAK.test(text.slice(at, end))) return null;
    at = end;
  }
  return at;
}

/** Whether text starts at `start` or right after the tags there: a mark before it is parted from it by a space. */
function startsText(text: string, start: number, roles: Roles, into: Writing): boolean {
  const at = pastTags(text, start);
  if (at === null) return false;
  const first = characterAt(text, at);
  const role = roles.get(at);
  if (role === undefined)
    return first !== CODE_SIGN && (WORD_CHARACTER.test(first) || STARTS_TEXT.test(first));
  if (role === 'closes') return false;
  if (roleIn(into, first) === 'opens') return true;
  // A quote the line has not opened yet opens here when text follows it.
  const next = pastTags(text, at + 1);
  return next !== null && /\S/u.test(text[next] ?? '');
}

type Gap = (next: number) => number | null;

/**
 * Tells where the space goes after a mark that ends at `next`; null when none
 * does. A closing tag keeps the mark, and the space stands after the tag:
 * «<b>Да,</b> дождь». Chinese and Japanese put none.
 */
function gapsOf(text: string, into: Writing): Gap {
  if (isCjk(into)) return () => null;
  let roles: Roles | undefined;
  return (next) => {
    let at = next;
    for (let end = tagEnd(text, at); end !== null && text[at + 1] === '/'; end = tagEnd(text, at))
      at = end;
    roles ??= quoteRoles(text, into);
    return startsText(text, at, roles, into) ? at : null;
  };
}

/**
 * Puts another text in place of each `mark` and of the spaces before it. `put`
 * is given the character before them, tags passed over ('' at the start of the
 * text), and answers null where the mark stays; `gap` tells where a space goes
 * after it. No regular expression looks for the spaces: the line is read by
 * index, and never back past the mark before.
 */
function replaceMark(
  text: string,
  mark: string,
  put: (before: string) => string | null,
  gap: (next: number, before: string) => number | null,
): string {
  let out = '';
  let done = 0;
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + mark.length)) {
    let start = at;
    while (start > done && isBlank(text[start - 1])) start--;
    const before = characterBefore(text, textEnd(text, start, done));
    const own = put(before);
    if (own === null) continue;
    const next = at + mark.length;
    const space = gap(next, before);
    out += text.slice(done, start) + own;
    if (space !== null) out += `${text.slice(next, space)} `;
    done = space ?? next;
  }
  return out + text.slice(done);
}

/** The comma Japanese parts the things of a list with; any other may stand between the digits of a number (1，000). */
const LIST_COMMA = '、';
const DIGIT = /\p{Nd}/u;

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
  let own = text;
  // A writing that ends a sentence with no mark has nothing to put in its place.
  if (isOriginalsOwn(from.fullStop, into) && into.fullStop !== '') {
    const line = own;
    const gap = gapsOf(line, into);
    // An ellipsis right after a full stop would join it: one run of dots on the next pass.
    const startsEllipsis = (next: number) => /[.…]/u.test(line[next] ?? '') && !isCjk(into);
    own = replaceMark(
      line,
      from.fullStop,
      (before) => (isKept(before) ? null : HAS_ITS_END.test(before) ? '' : into.fullStop),
      (next) => (startsEllipsis(next) ? next : gap(next)),
    );
  }
  if (isOriginalsOwn(from.comma, into)) {
    const line = own;
    const gap = gapsOf(line, into);
    const isInNumber = (before: string, next: number) =>
      from.comma !== LIST_COMMA && DIGIT.test(before) && DIGIT.test(characterAt(line, next));
    own = replaceMark(
      line,
      from.comma,
      (before) => (isKept(before) ? null : into.comma),
      (next, before) => (isInNumber(before, next) ? null : gap(next)),
    );
  }
  return own;
}

/** The marks of the original's writing the text holds, each once; '' when it holds none. An apostrophe is none of them. */
export function sourceMarksLeft(text: string, pair: LanguagePair): string {
  const { punctuation } = writingOf(pair.source);
  const into = writingOf(pair.target);
  const isQuoted = text.includes('‘');
  // ’ after a word closes a quotation only in a line that opened one: Italian writes «un po’».
  const isWordsOwn = (at: number) =>
    isApostrophe(text, at) ||
    (text[at] === '’' && !isQuoted && WORD_CHARACTER.test(characterBefore(text, at)));
  const left = new Set<string>();
  for (let at = 0; at < text.length; at++) {
    const mark = text[at] ?? '';
    if (punctuation.includes(mark) && isOriginalsOwn(mark, into) && !isWordsOwn(at)) left.add(mark);
  }
  return [...left].join('');
}
