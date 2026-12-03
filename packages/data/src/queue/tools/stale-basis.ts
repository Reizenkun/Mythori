/**
 * Thrown by a completing write that finds the job's basis out of date. Its message is the reason
 * the job is closed with. A blank reason is refused with a TypeError.
 */
export class StaleBasisError extends Error {
  constructor(reason: string) {
    if (reason.trim() === '') {
      throw new TypeError('a stale basis needs a reason the job is closed with');
    }
    super(reason);
    this.name = 'StaleBasisError';
  }
}
