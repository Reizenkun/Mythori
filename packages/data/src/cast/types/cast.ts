import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { CastOutput } from '@mythori/shared/types/project/cast.ts';

/** A character as the reading of the game's lines needs it. */
export interface CastCard {
  id: string;
  /** The name the game's files give, and the one the model is shown. */
  source: string;
  aliases: string[];
}

/** A line of the game as the reading needs it. */
export interface CastLine {
  id: string;
  kind: LineKind;
  /** The speaker as the files name him; null for none. */
  speaker: string | null;
  source: string;
}

/** What one question shows of one character: the lines are numbered through the whole question. */
export interface CastEvidence {
  /** The card's `source`. */
  id: string;
  names: string[];
  lines: { n: number; id: string; text: string }[];
}

/** A gender the model answered with a line the code had shown it for that character. */
export interface CastFact {
  /** The card's `source`. */
  id: string;
  gender: 'm' | 'f';
  lineId: string;
}

/** Every line of the game that concerns one character, in the portions a model reads one at a time. */
export interface CastReading {
  /** The card's `source`. */
  id: string;
  names: string[];
  portions: { id: string; text: string }[][];
}

/**
 * The ids of the lines that showed each gender of one character so far, one for a portion, and
 * how many portions in a row showed nothing.
 */
export interface CastVotes {
  m: string[];
  f: string[];
  silent: number;
}

/**
 * How the reading of one character ended: a gender, lines for both genders, or nothing in the
 * text. `m` and `f` are the ids of all the lines that voted, those against a gender that won too.
 */
export type CastVerdict =
  | { state: 'fact'; gender: 'm' | 'f'; m: string[]; f: string[] }
  | { state: 'contradiction'; m: string[]; f: string[] }
  | { state: 'none' };

/** What came of one question. */
export type CastAnswer =
  | { kind: 'answered'; output: CastOutput }
  /** The model gave no answer that can be read: the question's characters leave this reading. */
  | { kind: 'unread'; why: 'refused' | 'cutOff' | 'unreadable' }
  /** The whole reading ends here. */
  | { kind: 'stop' };

/** What the reading asks its questions through and tells its results to. */
export interface CastRounds {
  ask(question: CastEvidence[]): Promise<CastAnswer>;
  /**
   * After each question: the verdicts it settled, and the names it left unread, each by the
   * card's `source`. The next question waits for it. A question that stopped the reading tells
   * nothing.
   */
  settled(verdicts: ReadonlyMap<string, CastVerdict>, unread: readonly string[]): Promise<void>;
}
