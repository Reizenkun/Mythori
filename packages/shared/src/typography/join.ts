import type { UtterancePart } from '../types/utterance/utterance.ts';
import { writingOf } from '../writing/index.ts';
import { OPEN_CLOSE, pairMarks } from './quote-marks.ts';

// A reply the game cuts into several lines is one phrase to its reader. A model
// that writes each line for itself closes the quotes on the last line or opens
// them on the first, and starts the next line with no space: where the engine
// puts the lines one after another, two words run into one. In one game all 222
// closing lines came so. Where a part stands in the reply tells both, whatever
// the model wrote.

const SPACE = /\s/u;
/** What may stand after the closing mark of a reply. */
const END_MARK = /[.!?…。！？]/u;
const SPACE_OR_END_MARK = /[\s.!?…。！？]/u;

/** The text without the marks it opens with and leaves open. */
function withoutLoneOpening(text: string, pairs: readonly [string, string][]): string {
  const { opening } = pairMarks(text, pairs);
  const start = text.length - text.trimStart().length;
  let at = start;
  while (opening.has(at)) {
    at++;
    while (SPACE.test(text[at] ?? '')) at++;
  }
  return text.slice(0, start) + text.slice(at);
}

/** The text without the marks it ends on and nothing in it opened. No quote opens at the end of a reply, so one that is not paired closes. */
function withoutLoneClosing(text: string, pairs: readonly [string, string][]): string {
  const { paired } = pairMarks(text, pairs);
  const isLoneAt = (at: number) => !paired.has(at) && pairs.some(([, close]) => close === text[at]);
  const beforePunctuation = (from: number) => {
    let at = from;
    while (SPACE_OR_END_MARK.test(text[at - 1] ?? '')) at--;
    return at;
  };
  const end = text.trimEnd().length;
  let punctuation = '';
  let at = end;
  for (let mark = beforePunctuation(at); isLoneAt(mark - 1); mark = beforePunctuation(at)) {
    punctuation = text.slice(mark, at) || punctuation;
    at = mark - 1;
    while (SPACE.test(text[at - 1] ?? '')) at--;
  }
  if (at === end) return text;
  const own = text.slice(0, at);
  return own + (END_MARK.test(own.at(-1) ?? '') ? '' : punctuation) + text.slice(end);
}

/**
 * The text without its half of the reply's speech marks: the first part opens
 * them and the last one closes them, each on its outer edge. A part that is
 * nothing but the mark stays: without it there would be no text.
 */
export function withoutPairHalf(
  text: string,
  part: UtterancePart,
  pairs: readonly [string, string][],
): string {
  if (part.isFirst === part.isLast) return text;
  const own = part.isFirst ? withoutLoneOpening(text, pairs) : withoutLoneClosing(text, pairs);
  return own.trim() === '' ? text : own;
}

/**
 * The text with the space between two parts, which the later one brings where
 * the engine puts nothing between them and the language parts words by spaces.
 */
export function withJoinSpace(text: string, part: UtterancePart, target: string): string {
  const isOurs = part.join === 'nothing' && writingOf(target).wrap === 'spaces';
  if (!isOurs || text.trim() === '') return text;
  const own = part.isLast ? text : text.trimEnd();
  return part.isFirst ? own : ` ${own.trimStart()}`;
}

/** What the two steps would change in a stored text, for counts. */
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
