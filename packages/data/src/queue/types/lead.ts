/** The lead of the queue, held by one program at a time through a session of its own. */
export interface LeadLock {
  /** False once the session that held the lock has ended, or after release(). */
  isHeld(): boolean;
  /** Gives the lead up. A second call does nothing. */
  release(): Promise<void>;
}
