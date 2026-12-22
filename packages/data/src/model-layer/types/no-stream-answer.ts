/** What the first bytes of a body are: a stream of events, something else, or not told yet. */
export type BodyStart = 'stream' | 'other' | 'blank' | 'partial';

/** An answer with a good status whose body is no stream of events, as far as it was read. */
export interface NoStreamAnswer {
  status: number;
  /** As `Headers` gives them: names in lower case. */
  headers: Record<string, string>;
  bytes: Uint8Array;
}
