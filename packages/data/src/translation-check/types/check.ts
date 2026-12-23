import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { CheckMarkKind } from '@mythori/shared/types/check/translation-check.ts';
import type { LineIssueCode } from '@mythori/shared/types/project/projects-api.ts';

/** The languages by the names the prompts call them. */
export interface CheckLanguages {
  sourceLang: string;
  targetLang: string;
}

/** A translated line as the requests of a check show it. */
export interface CheckedLine {
  /** Its number, the same in every request of its scene. */
  n: number;
  lineId: string;
  kind: LineKind;
  /** The speaker's name as the prompt gives it; null for none. */
  speaker: string | null;
  source: string;
  /** The translation as it stands. */
  text: string;
}

/** A line to write anew. */
export interface AskedFix {
  n: number;
  /** What the new text has to meet. */
  notes: string[];
  /** The text another model wrote for it that was not accepted. */
  tried?: string;
}

/** A line written anew, to be held against its notes. */
export interface ConfirmRow {
  line: CheckedLine;
  notes: string[];
  fixed: string;
}

/** A line a check asks about, with the versions its request showed. */
export interface AskedLine {
  n: number;
  lineId: string;
  /** The number of the translation's version. */
  seq: number;
  sourceRevision: number;
}

/** What a model found wrong with a line, and the versions of the line it read. */
export interface NewMark {
  lineId: string;
  kind: CheckMarkKind;
  problem: string;
  hint: string;
  seq: number;
  sourceRevision: number;
}

/** The lines an answer writes anew, by their numbers. */
export interface ReadTexts {
  texts: ReadonlyMap<number, string>;
  /** The lines from the first number on that has two different texts: whose text is whose is not known. */
  slipped: ReadonlySet<number>;
}

/** What an answer says of the lines written anew, by their numbers: each is in one of the three. */
export interface ReadConfirms {
  /** Their new texts meet their notes. */
  met: ReadonlySet<number>;
  unmet: ReadonlySet<number>;
  /** The answer says nothing of the line, or both that its text meets the notes and that it does not. */
  unanswered: ReadonlyMap<number, 'no_answer' | 'conflict'>;
}

/**
 * Why a line has no new text to go on with. Of the request as a whole: the model refused it, its
 * answer was cut off, or it could not be read. Of the line:
 * - `no_answer`: the answer holds no text for it;
 * - `slipped`: the answer's numbers slipped at this line or before it, so its text may be another's;
 * - `text_refused`: the text is blank, too long or no text the database keeps;
 * - `unchanged`: the text is the one the notes are on;
 * - `tokens_changed`: a mark the game reads was lost, added or changed;
 * - a code of the checks every translation passes before it is written.
 */
export type FixFault =
  | 'refused'
  | 'cut_off'
  | 'unreadable'
  | 'no_answer'
  | 'slipped'
  | 'text_refused'
  | 'unchanged'
  | 'tokens_changed'
  | LineIssueCode;
