import type { MarkedLine } from '../types/utterance/utterance.ts';
import { ROUND_BRACKETS } from '../typography/end-mark.ts';
import { isApostropheLike, unpairedMarks } from '../typography/quote-marks.ts';
import { QUOTE_PAIRS } from '../writing/index.ts';

// A reply the game cuts into several lines, where no adapter tells of the cut:
// a line opens its speech mark and leaves it open, the same voice goes on, and
// one of the next lines closes it. The words at the cut say less: most first
// parts of one game's 223 such replies stop on a whole sentence.

/** A longer run is a mark somebody forgot to close, not a reply. */
export const UTTERANCE_PARTS_MAX = 6;

/** A pair of two equal marks (" everywhere, ” in Swedish) is not read: the half of one on a line does not tell which half it is. */
const PAIRS = [
  ...QUOTE_PAIRS.filter((pair) => pair[0] !== pair[1] && !isApostropheLike(pair)),
  ...ROUND_BRACKETS,
];

/** The marks the line opens and leaves open, the outermost first. A line that also closes the pair of one before it opens it tells nothing by that pair. */
function marksLeftOpen(source: string): string[] {
  const { opening, closing } = unpairedMarks(source, PAIRS);
  const strays = new Set([...closing].map((at) => source[at]));
  const isStray = (mark: string) =>
    PAIRS.some(([open, close]) => open === mark && strays.has(close));
  const marks = new Set([...opening].map((at) => source[at] ?? ''));
  return [...marks].filter((mark) => !isStray(mark));
}

/** The lines from `first` to the one that closes the mark `first` leaves open; null when another voice or another reply comes before it. */
function partsUntilClosed(
  lines: readonly MarkedLine[],
  first: number,
  opened: string,
): number[] | null {
  const pairs = PAIRS.filter(([open]) => open === opened);
  const parts = [first];
  for (let at = first + 1; parts.length < UTTERANCE_PARTS_MAX; at++) {
    const line = lines[at];
    const isSameVoice =
      line?.kind === lines[first]?.kind && line?.speaker === lines[first]?.speaker;
    if (line === undefined || !isSameVoice) return null;
    parts.push(at);
    const { opening, closing, hasPair } = unpairedMarks(line.source, pairs, opened);
    if (closing.size > 0) return opening.size === 0 ? parts : null;
    if (opening.size > 0 || hasPair) return null;
  }
  return null;
}

/** The utterances the marks tell among the lines of one scene, in order: each is the indexes of its parts, two or more. */
export function utterancesByMarks(lines: readonly MarkedLine[]): number[][] {
  const utterances: number[][] = [];
  let at = 0;
  while (at < lines.length) {
    let parts: number[] | null = null;
    for (const mark of marksLeftOpen(lines[at]?.source ?? ''))
      parts ??= partsUntilClosed(lines, at, mark);
    if (parts !== null) utterances.push(parts);
    at += parts?.length ?? 1;
  }
  return utterances;
}
