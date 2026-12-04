/** The lead of the queue, held by one program at a time through a session of its own. */
export interface LeadLock {
  /** False once the session that held the lock has ended, or after release(). */
  isHeld(): boolean;
  /**
   * Gives the lead up, and its connection back to the pool. Call it before the database is
   * closed: the close waits for every connection taken. A lead that was lost has already given
   * its connection back. A second call returns the first call's promise.
   */
  release(): Promise<void>;
}
