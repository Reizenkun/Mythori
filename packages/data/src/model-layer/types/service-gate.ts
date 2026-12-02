/** What an answer's headers say of its service's limit (service-gate.ts), in milliseconds from now. */
export interface RateHeaders {
  /** How long every request to the service waits: Retry-After, or the reset of a count that is spent. */
  waitMs?: number;
  /** The least gap between requests its counts allow: the time to the reset over the requests left. */
  gapMs?: number;
}
