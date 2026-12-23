import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { ownConnection, workspaces } from '../../../database/index.ts';
import { HELD_TEST_TIMEOUT_MS, heldLock, untilWaiting } from '../../store/held-lock.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../system/open-test-database.ts';
import type { HeldLock, HeldLockOptions } from '../../types/held-lock.ts';
import type { TestDatabase } from '../../types/test-database.ts';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
const SHORT_HOLD_MS = 300;
// Longer than the short hold: a hold counted from the lock would be over.
const LATE_START_MS = 600;
// A Node timer fires a little early: a wait it makes may measure this much short.
const EARLY_TIMER_MS = 5;
const SHORT_WAITER_LIMIT_MS = 200;
// Several looks of a holder.
const SEVERAL_LOOKS_MS = 100;

let database: TestDatabase | undefined;
let db: Database;
let firstId: string;
let secondId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  firstId = database.workspaceId;
  secondId = randomUUIDv7();
  await db.insert(workspaces).values({ id: secondId, name: '', ownerId: database.userId });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** The workspace's row held for update, its id given as the lock's value. */
function heldWorkspace(id: string, options?: HeldLockOptions): HeldLock<string | undefined> {
  return heldLock(
    db,
    async (transaction) => {
      const [row] = await transaction
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, id))
        .for('update');
      return row?.id;
    },
    options,
  );
}

/** Another session's lock on the workspace's row, let go as soon as it is had. */
async function lockOnce(id: string, noWait = false): Promise<void> {
  const row = db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id));
  await (noWait ? row.for('update', { noWait }) : row.for('update'));
}

/** How many connections the pool has open; drizzle keeps it as $client, which the type leaves out. */
function openConnections(): number {
  const client = '$client' in db ? db.$client : undefined;
  if (!(client instanceof pg.Pool)) {
    throw new Error('the test database was not opened over a pool of connections');
  }
  return client.totalCount;
}

describe('heldLock', { timeout: HELD_TEST_TIMEOUT_MS }, () => {
  test('holds the lock once it says so, and gives what the taking gave', async () => {
    const held = heldWorkspace(firstId);
    try {
      expect(await held.locked).toBe(firstId);
      await expect(lockOnce(firstId, true)).rejects.toHaveProperty(
        'cause.code',
        LOCK_NOT_AVAILABLE,
      );
    } finally {
      held.release();
      await held.done;
    }
    await lockOnce(firstId, true);
  });

  test('a statement that comes late finds the lock held, and waits the whole hold from then', async () => {
    // Every connection the pool has is taken, so that the late statement opens one of its own after
    // the holder's first look: the case in which a look can miss it.
    const taken: PoolClient[] = [];
    let held: HeldLock<unknown> | undefined;
    let waiting: Promise<void> | undefined;
    try {
      const open = openConnections();
      while (taken.length < open) {
        taken.push(await ownConnection(db));
      }
      held = heldWorkspace(firstId, { heldAfterWaitMs: SHORT_HOLD_MS });
      await held.locked;
      await delay(LATE_START_MS);
      const startedMs = performance.now();
      waiting = lockOnce(firstId);
      await untilWaiting(held, waiting);
      await waiting;
      expect(performance.now() - startedMs).toBeGreaterThanOrEqual(SHORT_HOLD_MS - EARLY_TIMER_MS);
    } finally {
      for (const client of taken) {
        client.release();
      }
      held?.release();
      await held?.done;
      await waiting?.catch(() => undefined);
    }
  });

  test('a statement that waits for another holder is not seen', async () => {
    const first = heldWorkspace(firstId);
    const second = heldWorkspace(secondId);
    let waiting: Promise<void> | undefined;
    try {
      await first.locked;
      await second.locked;
      waiting = lockOnce(secondId);
      await untilWaiting(second, waiting);
      await delay(SEVERAL_LOOKS_MS);
      first.release();
      await expect(first.waitedFor).rejects.toThrow(
        'the lock was released before a statement came to wait for it',
      );
    } finally {
      first.release();
      second.release();
      await Promise.all([first.done, second.done]);
      await waiting?.catch(() => undefined);
    }
  });

  test('lets the lock go when no statement comes within the limit, and says so', async () => {
    const held = heldWorkspace(firstId, { waiterLimitMs: SHORT_WAITER_LIMIT_MS });
    try {
      await held.locked;
      await expect(held.waitedFor).rejects.toThrow(
        `no statement came to wait for the lock within ${SHORT_WAITER_LIMIT_MS} ms`,
      );
      await held.done;
      await lockOnce(firstId, true);
    } finally {
      held.release();
      await held.done;
    }
  });

  test('looks for its whole limit from the lock on, also when the lock comes late', async () => {
    const first = heldWorkspace(firstId);
    let second: HeldLock<unknown> | undefined;
    try {
      await first.locked;
      second = heldWorkspace(firstId, { waiterLimitMs: SHORT_WAITER_LIMIT_MS });
      await untilWaiting(first, second.done);
      // Past the second's whole limit: a look counted from its transaction's start would be over.
      await delay(LATE_START_MS);
      const beforeLockMs = performance.now();
      first.release();
      await expect(second.waitedFor).rejects.toThrow('no statement came to wait for the lock');
      expect(performance.now() - beforeLockMs).toBeGreaterThanOrEqual(SHORT_WAITER_LIMIT_MS);
    } finally {
      first.release();
      second?.release();
      await Promise.all([first.done, second?.done]);
    }
  });

  test('a taking that fails is told by done alone, when nobody reads the lock', async () => {
    const failure = new Error('the taking failed on purpose');
    const held = heldLock(db, () => Promise.reject(failure));
    await expect(held.done).rejects.toBe(failure);
  });

  test('writes in the holder’s transaction before the commit', async () => {
    const held = heldWorkspace(secondId, {
      beforeCommit: async (transaction) => {
        await transaction
          .update(workspaces)
          .set({ name: 'written by the holder' })
          .where(eq(workspaces.id, secondId));
      },
    });
    try {
      await held.locked;
    } finally {
      held.release();
      await held.done;
    }
    const rows = await db.select().from(workspaces).where(eq(workspaces.id, secondId));
    expect(rows).toMatchObject([{ name: 'written by the holder' }]);
  });
});

test('the wait for a waiting statement ends with the statement when it never waits', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const held = heldWorkspace(firstId);
  try {
    await held.locked;
    const failure = new Error('the statement failed on purpose');
    await expect(untilWaiting(held, Promise.reject(failure))).rejects.toBe(failure);
    await expect(untilWaiting(held, Promise.resolve(null))).rejects.toThrow(
      'the statement ended before it was seen to wait for the lock',
    );
  } finally {
    held.release();
    await held.done;
  }
});
