import { SPLIT_REASON } from './split-reason.ts';

/**
 * Thrown by a completing write that finds the job's basis out of date. Its message is the reason
 * the job is closed with. A reason that is blank, holds a null character the database cannot
 * keep, or is the reason of a split, as which a stale job would be read, is refused with a
 * TypeError.
 */
export class StaleBasisError extends Error {
  constructor(reason: string) {
    if (reason.trim() === '') {
      throw new TypeError('a stale basis needs a reason the job is closed with');
    }
    if (reason.includes('\u0000')) {
      throw new TypeError(
        'the reason of a stale basis holds a null character the database refuses',
      );
    }
    if (reason === SPLIT_REASON) {
      throw new TypeError(`the reason of a stale basis cannot be "${SPLIT_REASON}", a split's`);
    }
    super(reason);
    this.name = 'StaleBasisError';
  }
}
