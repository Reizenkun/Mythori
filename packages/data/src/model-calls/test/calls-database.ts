import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { Database, Transaction } from '../../database/index.ts';
import { modelCalls, modelChoices, roleHolds, workspaces } from '../../database/index.ts';
import type { Claimed } from '../../queue/index.ts';
import { createQueue } from '../../queue/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';
import type { Role, RoleHold } from '../types/role-holds.ts';

/** A lease no test outlives. */
const LEASE_MS = 60_000;

/** The longest a held lock's transaction waits for it: the database ends the wait. */
const LOCK_TAKEN_LIMIT_MS = 20_000;
/** The longest a lock stays held: a write's own limit on its wait for it ends well before. */
const ROW_HOLD_LIMIT_MS = 30_000;
/** The timeout of a test that uses one held lock: past both, so that each ends with its own reason. */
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
 * Refuses every insert of a hold, one that would renew a hold too, until what this gives is
 * called: do so in a finally. A trial, its return and a release go through.
 */
export async function refuseHolds(db: Database): Promise<() => Promise<void>> {
  await db.transaction(async (transaction) => {
    await transaction.execute(
      sql`create function refuse_hold() returns trigger language plpgsql
          as $$ begin raise exception 'a test refuses the hold'; end $$`,
    );
    await transaction.execute(
      sql`create trigger refuse_hold before insert on ${roleHolds}
          for each row execute function refuse_hold()`,
    );
  });
  return async () => {
    // The trigger goes with its function.
    await db.execute(sql`drop function refuse_hold() cascade`);
  };
}

/** A lock another connection's transaction keeps until released. Release it in a finally. */
interface HeldLock {
  /** Rejects with the lock's own error. */
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
}

/** The role's hold locked for update: a write of it waits. */
export function heldHold(db: Database, { workspaceId, field }: Role): HeldLock {
  return heldLock(db, async (transaction) => {
    await transaction
      .select({ field: roleHolds.field })
      .from(roleHolds)
      .where(and(eq(roleHolds.workspaceId, workspaceId), eq(roleHolds.field, field)))
      .for('update');
  });
}

/** The field's choice locked as a save under way holds it: a write of the role's hold waits. */
export function heldChoice(db: Database, { workspaceId, field }: Role): HeldLock {
  return heldLock(db, async (transaction) => {
    await transaction
      .select({ field: modelChoices.field })
      .from(modelChoices)
      .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.field, field)))
      .for('no key update');
  });
}

/** The choices of every field locked, reading included: the reading of a field's model waits. */
export function heldChoices(db: Database): HeldLock {
  return heldLock(db, async (transaction) => {
    await transaction.execute(sql`lock table ${modelChoices} in access exclusive mode`);
  });
}

/** The log of calls locked, reading included: the reading of a proof waits. */
export function heldCallLog(db: Database): HeldLock {
  return heldLock(db, async (transaction) => {
    await transaction.execute(sql`lock table ${modelCalls} in access exclusive mode`);
  });
}

/** Waits until a statement of this database that begins so waits on a lock, for limitMs at most. */
export async function waitsOnLock(db: Database, begins: string, limitMs: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const waiting = await db.execute(
        sql`select pid from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and starts_with(query, ${begins})`,
      );
      expect(waiting.rows).toHaveLength(1);
    },
    { timeout: limitMs },
  );
}

/**
 * The lock kept for ROW_HOLD_LIMIT_MS at most, counted from the lock: on a loaded machine the
 * taking of it can last seconds, which are not to shorten the hold.
 */
function heldLock(db: Database, take: (transaction: Transaction) => Promise<void>): HeldLock {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_TAKEN_LIMIT_MS}`));
    await take(transaction);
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
