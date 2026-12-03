import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { jobs, runs, workspaces } from '../../database/index.ts';
import type { EventStore, NewEvent } from '../../events/index.ts';
import { EventHub } from '../../events/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';
import type { RunsDatabase } from '../types/runs-database.ts';

// The longest a held row stays held: past the runs' own limit on a wait for a row, so that the
// limit ends the wait first, and short of a held test's timeout, so that a wait the runs do not
// end fails with its own reason instead of holding the row from the tests after it.
const ROW_HOLD_LIMIT_MS = 10_000;

let opened: TestDatabase | undefined;

/** For beforeAll: a migrated database of the test file's own, with a second workspace. */
export async function openRunsDatabase(): Promise<RunsDatabase> {
  // Recorded before the insert: when the insert fails, closeRunsDatabase still closes it.
  opened = await openTestDatabase();
  const { db, userId, workspaceId } = opened;
  const otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
  return { db, userId, workspaceId, otherWorkspaceId };
}

/** For afterAll: stops the server and removes its folder. */
export async function closeRunsDatabase(): Promise<void> {
  await opened?.close();
}

/** For beforeEach: no run and no job is left; the user and both workspaces stay. */
export async function emptyRuns(db: Database): Promise<void> {
  await db.execute(sql`truncate ${runs}, ${jobs} restart identity cascade`);
}

// The runs only publish: a read of the events back is a mistake of the test.
function readNothing(): never {
  throw new Error('the runs tests read no events back');
}

/** A hub whose store keeps every event published, in order, in `published`. */
export function recordingHub(): { hub: EventHub; published: NewEvent[] } {
  const published: NewEvent[] = [];
  const store: EventStore = {
    insert: async (event) => {
      published.push(event);
      return { id: published.length, createdAt: Date.now() };
    },
    page: readNothing,
    bounds: readNothing,
    prune: readNothing,
  };
  return { hub: new EventHub(store), published };
}

/** A hub whose store refuses every event with the error. */
export function failingHub(error: Error): EventHub {
  const store: EventStore = {
    insert: () => Promise.reject(error),
    page: readNothing,
    bounds: readNothing,
    prune: readNothing,
  };
  return new EventHub(store);
}

/** A row another connection holds locked: release it in a finally. */
interface HeldRow {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
}

/**
 * The workspace's row locked as a start locks it, by a transaction of another connection, until
 * released and for ROW_HOLD_LIMIT_MS at most.
 */
export function heldWorkspace(db: Database, workspaceId: string): HeldRow {
  return heldBy(db, (transaction) =>
    transaction
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('no key update'),
  );
}

/**
 * The run's row locked as an end locks it, by a transaction of another connection, until released
 * and for ROW_HOLD_LIMIT_MS at most.
 */
export function heldRun(db: Database, runId: number): HeldRow {
  return heldBy(db, (transaction) =>
    transaction.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for('update'),
  );
}

/** The row the lock takes, held by a transaction of its own until released. */
function heldBy(db: Database, lock: (transaction: Transaction) => Promise<unknown>): HeldRow {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const holdLimit = setTimeout(() => released.resolve(), ROW_HOLD_LIMIT_MS);
  const done = db.transaction(async (transaction) => {
    await lock(transaction);
    locked.resolve();
    await released.promise;
  });
  // A failed lock ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  const release = (): void => {
    clearTimeout(holdLimit);
    released.resolve();
  };
  return { locked: locked.promise, release, done };
}
