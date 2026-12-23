import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';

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
