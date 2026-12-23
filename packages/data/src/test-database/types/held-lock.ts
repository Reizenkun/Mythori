import type { Transaction } from '../../database/index.ts';

export interface HeldLockOptions {
  /** How long the lock stays held after a statement is seen to wait for it. Default 10 s. */
  heldAfterWaitMs?: number;
  /** How long the holder looks for a waiting statement before it lets go. Default 20 s. */
  waiterLimitMs?: number;
  /** Runs in the holder's transaction after it lets go, before the commit. */
  beforeCommit?: (transaction: Transaction) => Promise<void>;
}

/** A lock another connection's transaction holds: release it in a finally. */
export interface HeldLock<T> {
  /** What `take` gave, once the lock is held. */
  locked: Promise<T>;
  /** Resolves once a statement of another session waits for a lock this transaction holds. */
  waitedFor: Promise<void>;
  release: () => void;
  done: Promise<void>;
}
