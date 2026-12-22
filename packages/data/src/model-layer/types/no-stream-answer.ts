/** An answer with a good status whose body ended and is no stream of events. */
export interface NoStreamAnswer {
  status: number;
  /** As `Headers` gives them: names in lower case. */
  headers: Record<string, string>;
  bytes: Uint8Array;
}
