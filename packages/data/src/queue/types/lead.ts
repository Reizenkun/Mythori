/** The lead of the queue, held by one program at a time through a session of its own. */
export interface LeadLock {
  /**
   * False once the session that held the lock has ended, after release(), and after a return that
   * did not end within its limit.
   */
  isHeld(): boolean;
  /**
   * Returns every running job to the queue and ends its running attempts as discarded: the count.
   * Every running job but those left out by id: the caller names the jobs it still has a work for.
   * Each job returned gets back the attempt its dead worker's claim counted; one asked to run again
   * starts over at none. It runs in the lead's own session, so it is done before the lead is free,
   * or not at all.
   * Rejects, with nothing begun, when the lead is not held or a return is already under way.
   * Rejects when it is not done within RETURN_LIMIT_MS, when the lead is given up meanwhile, and
   * when the session ends meanwhile: after each of these the lead is no longer held.
   */
  returnAbandoned(exceptIds?: readonly number[]): Promise<number>;
  /**
   * Gives the lead up, and its connection back to the pool. Call it before the database is
   * closed: the close waits for every connection taken. A lead that was lost has already given
   * its connection back. A second call returns the first call's promise. While a return is under
   * way it ends the session without unlocking first.
   */
  release(): Promise<void>;
}
