import type { CastFact, CastVerdict, CastVotes } from '../types/cast.ts';

// When the reading of one character ends. A main character has thousands of lines; a gender shows
// in a few of them. Each portion gives one line the code verified, or none, and the count decides:
// no model weighs the whole.

/** Portions that agree, with none against, settle a gender. */
const AGREEING = 2;
/**
 * Portions in a row that show nothing end the reading. A character with much to read is given more
 * of them, a tenth of their portions: three left one game's heroine of 3,529 lines unread after 96.
 */
const SILENT = 3;
const SILENT_MOST = 8;
const PORTIONS_FOR_ONE_SILENT = 10;
/** Portions with a line read before lines for both genders are decided by their count. */
const DISPUTED = 6;
/** A gender wins a dispute with this many lines, and this many times the other's. */
const LEAD = 3;

export const noVotes = (): CastVotes => ({ m: [], f: [], silent: 0 });

/** The votes after one more portion: with the line it showed, or without one. */
export function withVote(
  votes: CastVotes,
  fact: Pick<CastFact, 'gender' | 'lineId'> | undefined,
): CastVotes {
  if (fact === undefined) {
    return { ...votes, silent: votes.silent + 1 };
  }
  return { ...votes, [fact.gender]: [...votes[fact.gender], fact.lineId], silent: 0 };
}

/**
 * How the reading ended after `read` of a character's `total` portions, or null while the next one
 * is still to be read.
 */
export function castVerdict(
  votes: CastVotes,
  portions: { read: number; total: number },
): CastVerdict | null {
  const { m, f, silent } = votes;
  const gender = m.length >= f.length ? 'm' : 'f';
  const lead = votes[gender].length;
  const against = m.length + f.length - lead;
  const fact: CastVerdict = { state: 'fact', gender, m, f };
  if (against === 0 && lead >= AGREEING) {
    return fact;
  }
  const silentForSize = Math.ceil(portions.total / PORTIONS_FOR_ONE_SILENT);
  const silentMost = Math.min(SILENT_MOST, Math.max(SILENT, silentForSize));
  const isOver =
    portions.read >= portions.total || silent >= silentMost || lead + against >= DISPUTED;
  if (!isOver) {
    return null;
  }
  if (lead === 0) {
    return { state: 'none' };
  }
  // One line and nothing against it: the game said it once.
  if (against === 0) {
    return fact;
  }
  const isWon = lead >= LEAD && lead >= LEAD * against;
  return isWon ? fact : { state: 'contradiction', m, f };
}
