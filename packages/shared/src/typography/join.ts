import type { UtterancePart } from '../types/utterance/utterance.ts';
import type { Writing } from '../types/writing/writing.ts';
import { writingOf } from '../writing/index.ts';
import { tagEnd, tagStart } from './characters.ts';
import { OPEN_CLOSE, pairMarks, pairMarksAfter } from './quote-marks.ts';

// A reply the game cuts into several lines is one phrase to its reader. A model
// that writes each line for itself closes the quotes on the last line or opens
// them on the first, and starts the next line with no space: where the engine
// puts the lines one after another, two words run into one. In one game all 222
// closing lines came so. Where a part stands in the reply tells both, whatever
// the model wrote.

const SPACE = /\s/u;
/** What may stand after the closing mark of a reply. */
const END_MARK = /[.!?…。！？]/u;

type Pairs = readonly [string, string][];

/** Where a text goes on after the spaces and the tags at `from`. */
function afterTags(text: string, from: number): number {
  let at = from;
  for (;;) {
    const end = SPACE.test(text[at] ?? '') ? at + 1 : tagEnd(text, at);
    if (end === null) return at;
    at = end;
  }
}

/** Where a text ends without the spaces, the end marks and the tags before `from`. */
function beforeTail(text: string, from: number): number {
  let at = from;
  for (;;) {
    const mark = text[at - 1] ?? '';
    const start = SPACE.test(mark) || END_MARK.test(mark) ? at - 1 : tagStart(text, at);
    if (start === null) return at;
    at = start;
  }
}

/**
 * The text as its marks are read: spaces in place of the tags before its first
 * word, for a quote right after a tag is otherwise taken for a closing one.
 */
function asRead(text: string, pairs: Pairs): string {
  let read = '';
  for (let at = 0; ; ) {
    const end = tagEnd(text, at);
    const mark = text[at] ?? '';
    if (end !== null) read += ' '.repeat(end - at);
    else if (SPACE.test(mark) || pairs.some(([open]) => open === mark)) read += mark;
    else return read + text.slice(at);
    at = end ?? at + 1;
  }
}

/** The marks the parts of a reply leave open, the outermost first. */
function leftOpen(parts: readonly string[], pairs: Pairs): string[] {
  let open: string[] = [];
  for (const text of parts) open = pairMarksAfter(asRead(text, pairs), pairs, open).leftOpen;
  return open;
}

/** The text without the marks it opens with and leaves open; the tags among them stay. */
function withoutLoneOpening(text: string, pairs: Pairs): string {
  const { opening } = pairMarks(asRead(text, pairs), pairs);
  let at = afterTags(text, 0);
  let kept = text.slice(0, at);
  while (opening.has(at)) {
    at++;
    while (SPACE.test(text[at] ?? '')) at++;
    const next = afterTags(text, at);
    kept += text.slice(at, next);
    at = next;
  }
  return kept + text.slice(at);
}

/** What follows a word or a closing mark, without its end marks and the spaces before them. */
function withoutEndMarks(tail: string): string {
  let kept = '';
  let spaces = '';
  for (let at = 0; at < tail.length; ) {
    const tag = tagEnd(tail, at);
    const piece = tail.slice(at, tag ?? at + 1);
    if (tag === null && SPACE.test(piece)) spaces += piece;
    else {
      if (tag !== null) kept += spaces + piece;
      spaces = '';
    }
    at += piece.length;
  }
  return kept;
}

/**
 * The text without the marks it ends on that nothing opened, in it or in the
 * parts before it. No quote opens at the end of a reply, so one that is not
 * paired closes. Of the end marks around those marks the innermost stay.
 */
function withoutLoneClosing(text: string, pairs: Pairs, before: readonly string[]): string {
  const { paired } = pairMarksAfter(asRead(text, pairs), pairs, leftOpen(before, pairs));
  const isLoneAt = (at: number) => !paired.has(at) && pairs.some(([, close]) => close === text[at]);
  const end = text.trimEnd().length;
  const tails: string[] = [];
  let at = end;
  let start = beforeTail(text, at);
  while (isLoneAt(start - 1)) {
    tails.push(text.slice(start, at));
    at = start - 1;
    while (SPACE.test(text[at - 1] ?? '')) at--;
    start = beforeTail(text, at);
  }
  if (tails.length === 0) return text;
  tails.push(text.slice(start, at));
  let isEnded = false;
  const kept = tails.reverse().map((tail) => {
    const tags = withoutEndMarks(tail);
    const own = isEnded ? tags : tail;
    isEnded ||= tags !== tail;
    return own;
  });
  return text.slice(0, start) + kept.join('') + text.slice(end);
}

/**
 * The text without its half of the reply's speech marks: the first part opens
 * them and the last one closes them, each on its outer edge. A mark whose
 * partner another part still holds is no half: it stays. So does a part that
 * is nothing but the mark: without it there would be no text.
 */
export function withoutPairHalf(text: string, part: UtterancePart, pairs: Pairs): string {
  if (part.isFirst === part.isLast) return text;
  const own = part.isFirst
    ? withoutLoneOpening(text, pairs)
    : withoutLoneClosing(text, pairs, part.before ?? []);
  return own.trim() === '' ? text : own;
}

/** The marks a language sets no space before, and those it sets none after. French keeps its spaces before ; : ! ? and inside « ». */
export function flushMarks(
  writing: Writing,
  { outer, inner }: Writing['quotes'],
): { before: string[]; after: string[] } {
  const isFrench = writing.rules.spacedPunctuation === true;
  const pairs = [outer, inner].filter(
    ([open, close]) => open !== close && !(isFrench && open === '«'),
  );
  // ’ is also the apostrophe: "rock ’n’ roll" keeps its space.
  const closing = pairs.map(([, close]) => close).filter((ch) => ch !== '’');
  return {
    before: [...(isFrench ? ',.)' : ',.!?:;)'), ...closing],
    after: ['(', ...pairs.map(([open]) => open)],
  };
}

/** Whether a part starts with a mark that stands right after the text before it. Two dots are an ellipsis: it leads the part on, as … does. */
function startsFlush(text: string, writing: Writing): boolean {
  if (text.startsWith('..')) return false;
  return flushMarks(writing, writing.quotes).before.includes(text[0] ?? '');
}

/**
 * The text with the space between two parts, which the later one brings where
 * the engine puts nothing between them and the language parts words by spaces.
 * A part that starts with a mark the language sets no space before brings none.
 */
export function withJoinSpace(text: string, part: UtterancePart, target: string): string {
  const writing = writingOf(target);
  const isOurs = part.join === 'nothing' && writing.wrap === 'spaces';
  if (!isOurs || text.trim() === '') return text;
  const own = part.isLast ? text : text.trimEnd();
  if (part.isFirst) return own;
  const later = own.trimStart();
  return startsFlush(later, writing) ? later : ` ${later}`;
}

/** What the two steps would change in a stored text, for counts. `tookSpace` tells of the space at the join: one set, or one taken away. */
export function mendedJoin(
  text: string,
  kind: string,
  part: UtterancePart,
  target: string,
): { text: string; lostPairHalf: boolean; tookSpace: boolean } {
  const pairs = [...OPEN_CLOSE, writingOf(target).quotes.outer];
  const whole = kind === 'dialogue' ? withoutPairHalf(text, part, pairs) : text;
  const mended = withJoinSpace(whole, part, target);
  return { text: mended, lostPairHalf: whole !== text, tookSpace: mended !== whole };
}
