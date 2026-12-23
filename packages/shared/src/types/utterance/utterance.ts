/** What the marks of a line are read by, to find the lines that are one utterance. */
export interface MarkedLine {
  kind: string;
  /** Null when the line has no speaker, or nobody knows whose it is. */
  speaker: string | null;
  source: string;
}
