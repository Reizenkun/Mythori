import type { JoinRule } from '../projects.ts';

/** What the marks of a line are read by, to find the lines that are one utterance. */
export interface MarkedLine {
  kind: string;
  /** Null when the line has no speaker, or nobody knows whose it is. */
  speaker: string | null;
  source: string;
}

/** Where a line stands in an utterance of several parts, and how its place joins them. */
export interface UtterancePart {
  isFirst: boolean;
  isLast: boolean;
  /** Left out: nobody established it. Null: the engine joins none. */
  join?: JoinRule | null;
  /**
   * The texts the parts before this one hold now, in their order; '' for a part with no text.
   * Left out for a first part, or when nothing is known of them: the part is then judged alone.
   */
  before?: readonly string[];
}
