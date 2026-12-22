import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import type { HeldLock, HeldLockOptions } from '../types/held-lock.ts';

// The holder's own wait for its lock, ended by the database: a lock that another holder never
// lets go fails with PostgreSQL's reason, not with the test's timeout.
const LOCK_TAKEN_LIMIT_MS = 20_000;
// The waiting statement's connection and its way to the lock are not the test's to control: on a
// loaded machine they take seconds.
const WAITER_LIMIT_MS = 20_000;
const WAITER_POLL_MS = 10;
// Past the 5 s the parts allow a wait for a lock, so that their limit ends the wait first. A limit
// set by mistake to more than this hold gets the lock and fails the test; one between the 5 s and
// this hold still ends the wait, and passes.
const HELD_AFTER_WAIT_MS = 10_000;
const TEST_MARGIN_MS = 20_000;
/** The timeout of a test that holds a lock: past every wait of the holder, one after another. */
export const HELD_TEST_TIMEOUT_MS =
  LOCK_TAKEN_LIMIT_MS + WAITER_LIMIT_MS + HELD_AFTER_WAIT_MS + TEST_MARGIN_MS;

/**
 * Whether a session waits for a lock that the transaction holds: `not granted` is a lock some
 * session waits for, and pg_blocking_pids says that it waits for this session, not for another
 * holder.
 *
 * The look is made inside the holder's own transaction, again and again, so it reads pg_locks,
 * which PostgreSQL reads anew each time. The list of sessions, pg_stat_activity, stays for a whole
 * transaction as its first look found it: a statement whose connection opened after that look was
 * never seen (measured on PostgreSQL 18.7). pg_stat_clear_snapshot() before each look would give
 * the same answer for a second statement per look.
 */
async function isWaitedFor(transaction: Transaction): Promise<boolean> {
  const result = await transaction.execute<{ waiting: number }>(
    sql`select count(*)::int as waiting from pg_locks
      where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`,
  );
  return (result.rows[0]?.waiting ?? 0) > 0;
}

/**
 * The locks `take` takes, held by a transaction of another connection. The time a lock stays held
 * counts from the moment a statement is seen to wait for it, so a statement that comes late still
 * finds it held; with no statement within the limit the holder lets go. Release it in a finally.
 */
export function heldLock<T>(
  db: Database,
  take: (transaction: Transaction) => Promise<T>,
  options: HeldLockOptions = {},
): HeldLock<T> {
  const { heldAfterWaitMs = HELD_AFTER_WAIT_MS, waiterLimitMs = WAITER_LIMIT_MS } = options;
  const { beforeCommit } = options;
  const locked = Promise.withResolvers<T>();
  const waitedFor = Promise.withResolvers<void>();
  const letGo = Promise.withResolvers<void>();
  let isReleased = false;

  /** Looks until a waiter is seen, the release or the limit: why no waiter was seen, or null. */
  async function lookForWaiter(transaction: Transaction): Promise<Error | null> {
    const deadline = performance.now() + waiterLimitMs;
    while (!isReleased) {
      if (await isWaitedFor(transaction)) {
        return null;
      }
      if (performance.now() >= deadline) {
        return new Error(`no statement came to wait for the lock within ${waiterLimitMs} ms`);
      }
      await delay(WAITER_POLL_MS);
    }
    return new Error('the lock was released before a statement came to wait for it');
  }

  const done = db.transaction(async (transaction) => {
    // The command refuses a bound parameter: its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_TAKEN_LIMIT_MS}`));
    locked.resolve(await take(transaction));
    const unseen = await lookForWaiter(transaction);
    if (unseen === null) {
      const hold = setTimeout(() => letGo.resolve(), heldAfterWaitMs);
      try {
        waitedFor.resolve();
        await letGo.promise;
      } finally {
        clearTimeout(hold);
      }
    } else {
      waitedFor.reject(unseen);
    }
    await beforeCommit?.(transaction);
  });
  // A test that never reads one of them leaves no unhandled rejection.
  locked.promise.catch(() => {});
  waitedFor.promise.catch(() => {});
  // A failed lock ends the waits on it with its own error, not with the test's timeout.
  done.catch((error: unknown) => {
    locked.reject(error);
    waitedFor.reject(error);
  });
  const release = (): void => {
    isReleased = true;
    letGo.resolve();
  };
  return { locked: locked.promise, waitedFor: waitedFor.promise, release, done };
}

/**
 * Resolves once a statement is seen to wait for the held lock. Rejects at once when the statement
 * the test started ends before that, with its own error if it failed.
 */
export function untilWaiting(held: HeldLock<unknown>, started: Promise<unknown>): Promise<void> {
  const ended = started.then((): never => {
    throw new Error('the statement ended before it was seen to wait for the lock');
  });
  return Promise.race([held.waitedFor, ended]);
}
