export interface AlignedRow {
  source: string;
  text: string;
}

/** Rows `from` up to `to`, by position in the chunk. */
export interface SlippedRange {
  from: number;
  to: number;
}
