import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { roleHolds, workspaces } from '../../database/index.ts';
import type { Claimed } from '../../queue/index.ts';
import { createQueue } from '../../queue/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';
import type { Role, RoleHold } from '../types/role-holds.ts';

/** A lease no test outlives. */
const LEASE_MS = 60_000;

/** The longest heldHold waits for the lock of its row: the database ends the wait. */
const LOCK_TAKEN_LIMIT_MS = 20_000;
/** The longest a held row stays held: a write's own limit on its wait for it ends well before. */
const ROW_HOLD_LIMIT_MS = 30_000;
/** The timeout of a test that uses heldHold: past both, so that each ends with its own reason. */
export const HELD_TEST_TIMEOUT_MS = LOCK_TAKEN_LIMIT_MS + ROW_HOLD_LIMIT_MS + 20_000;

let opened: TestDatabase | undefined;

/**
 * For beforeAll: a migrated database of the test file's own with its user and workspace, and
 * `claimNew`, which adds a job of a scope of its own and takes it: an attempt whose calls the log
 * can hold.
 */
export async function openCallsDatabase(): Promise<{
  db: Database;
  userId: string;
  workspaceId: string;
  claimNew: () => Promise<Claimed>;
}> {
  opened = await openTestDatabase();
  const { db, userId, workspaceId } = opened;
  const queue = createQueue(db);
  const claimNew = async (): Promise<Claimed> => {
    // A kind of the job's own: a claim by it takes no job an earlier test left, neither one
    // handed back nor one whose lease ran out.
    const kind = `calls-test-${randomUUIDv7()}`;
    const id = await queue.enqueue({ workspaceId, kind, scope: randomUUIDv7() });
    const claimed = await queue.claim('w', { kinds: [kind] }, LEASE_MS);
    if (claimed?.job.id !== id) {
      throw new Error(`the claim did not take the new job ${id}`);
    }
    return claimed;
  };
  return { db, userId, workspaceId, claimNew };
}

/** For afterAll: stops the server and removes its folder. */
export async function closeCallsDatabase(): Promise<void> {
  await opened?.close();
}

/** Adds a second workspace of the user and gives its id. */
export async function otherWorkspace(db: Database, userId: string): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(workspaces).values({ id, name: '', ownerId: userId });
  return id;
}

/** The holds of every workspace: the workspaces in the order they were made, each by field. */
export async function allHolds(db: Database): Promise<RoleHold[]> {
  return await db
    .select()
    .from(roleHolds)
    .orderBy(asc(roleHolds.workspaceId), asc(roleHolds.field));
}

/**
 * The role's hold locked for update by a transaction of another connection, until released and
 * for ROW_HOLD_LIMIT_MS at most, counted from the lock: on a loaded machine the taking of it can
 * last seconds, which are not to shorten the hold. `locked` rejects with the lock's own error.
 * Release it in a finally.
 */
export function heldHold(
  db: Database,
  { workspaceId, field }: Role,
): { locked: Promise<void>; release: () => void; done: Promise<void> } {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_TAKEN_LIMIT_MS}`));
    await transaction
      .select({ field: roleHolds.field })
      .from(roleHolds)
      .where(and(eq(roleHolds.workspaceId, workspaceId), eq(roleHolds.field, field)))
      .for('update');
    const holdLimit = setTimeout(() => released.resolve(), ROW_HOLD_LIMIT_MS);
    try {
      locked.resolve();
      await released.promise;
    } finally {
      clearTimeout(holdLimit);
    }
  });
  // A failed lock ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  return { locked: locked.promise, release: () => released.resolve(), done };
}
