/** An insert whose commit was sent and not answered: the row may be stored or not. */
export class EventOutcomeUnknownError extends Error {
  constructor(why: string, cause?: unknown) {
    super(`the event may be stored or not: ${why}`, cause === undefined ? undefined : { cause });
    this.name = 'EventOutcomeUnknownError';
  }
}
