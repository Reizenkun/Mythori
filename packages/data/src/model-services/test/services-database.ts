import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { asc, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { modelChoices, roleHolds } from '../../database/index.ts';
import { SERVICE_LOCK_WAIT_LIMIT_MS } from '../store/services.ts';

// The longest a held row's transaction waits for its own locks: the database ends the wait.
export const LOCK_TAKEN_LIMIT_MS = 20_000;
// The longest a held row stays held, counted from its lock: past a change's limit on its wait and
// what the change does before it comes to the row, so that the limit ends the wait first.
export const ROW_HOLD_LIMIT_MS = SERVICE_LOCK_WAIT_LIMIT_MS + 25_000;
// Past both, so that each ends with its own reason instead of the test's timeout, and no row stays
// held from the tests after it.
export const HELD_TEST_TIMEOUT_MS = LOCK_TAKEN_LIMIT_MS + ROW_HOLD_LIMIT_MS + 20_000;

interface HeldRow {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
}

/**
 * A transaction of another connection that runs `hold` and stays open until released, or for
 * ROW_HOLD_LIMIT_MS at most, counted from the end of `hold`: on a loaded machine the connection
 * and the taking of the lock can last seconds, which are not to shorten the time the row is held.
 * `locked` rejects when the transaction fails. Release it in a finally.
 */
export function holder(
  db: Database,
  hold: (transaction: Transaction) => Promise<unknown>,
): HeldRow {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_TAKEN_LIMIT_MS}`));
    await hold(transaction);
    const holdLimit = setTimeout(() => released.resolve(), ROW_HOLD_LIMIT_MS);
    try {
      locked.resolve();
      await released.promise;
    } finally {
      clearTimeout(holdLimit);
    }
  });
  // A failed hold ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  return { locked: locked.promise, release: () => released.resolve(), done };
}

/** How often each field of the workspace was saved. */
export async function counts(db: Database, workspaceId: string): Promise<Record<string, number>> {
  const rows = await db
    .select()
    .from(modelChoices)
    .where(eq(modelChoices.workspaceId, workspaceId));
  return Object.fromEntries(rows.map((row) => [row.field, row.generation]));
}

/** The fields of the workspace that have a hold, by field. */
export async function heldNow(db: Database, workspaceId: string): Promise<ModelField[]> {
  const rows = await db
    .select()
    .from(roleHolds)
    .where(eq(roleHolds.workspaceId, workspaceId))
    .orderBy(asc(roleHolds.field));
  return rows.map((row) => row.field);
}
