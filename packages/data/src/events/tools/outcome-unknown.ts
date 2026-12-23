/**
 * An insert whose commit was sent and brought no success, by an error or by no answer in time: the
 * row may be stored or not.
 */
export class EventOutcomeUnknownError extends Error {
  /** The reason alone, for a caller that names the event and its outcome in words of its own. */
  readonly why: string;

  constructor(why: string, cause?: unknown) {
    super(`the event may be stored or not: ${why}`, cause === undefined ? undefined : { cause });
    this.name = 'EventOutcomeUnknownError';
    this.why = why;
  }
}
