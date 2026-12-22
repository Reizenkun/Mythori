/** An insert the store or its database refused: no row of the event is stored. */
export class EventNotStoredError extends Error {
  /** The reason alone, for a caller that names the event and its outcome in words of its own. */
  readonly why: string;

  constructor(why: string, cause: unknown) {
    super(`the event was not stored: ${why}`, { cause });
    this.name = 'EventNotStoredError';
    this.why = why;
  }
}
