import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { jobs, roleHolds, runs, workspaces } from '../../database/index.ts';
import type { EventStore, NewEvent } from '../../events/index.ts';
import { EventHub } from '../../events/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { heldLock, openTestDatabase } from '../../test-database/index.ts';
import type { HeldRow, RunsDatabase } from '../types/runs-database.ts';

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

/**
 * For beforeEach: no run, no job and no hold of a model role is left; the user and both workspaces
 * stay.
 */
export async function emptyRuns(db: Database): Promise<void> {
  await db.execute(sql`truncate ${runs}, ${jobs}, ${roleHolds} restart identity cascade`);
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
  };
  return { hub: new EventHub(store), published };
}

/** A hub whose store refuses every event with the error. */
export function failingHub(error: Error): EventHub {
  const store: EventStore = {
    insert: () => Promise.reject(error),
    page: readNothing,
    bounds: readNothing,
  };
  return new EventHub(store);
}

/**
 * The workspace's row locked as a start locks it, by a transaction of another connection, until
 * released: heldLock says for how long at most.
 */
export function heldWorkspace(db: Database, workspaceId: string): HeldRow {
  return heldLock(db, async (transaction) => {
    await transaction
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('no key update');
  });
}

/**
 * The run's row locked as an end locks it, by a transaction of another connection, until released:
 * heldLock says for how long at most.
 */
export function heldRun(db: Database, runId: number): HeldRow {
  return heldLock(db, async (transaction) => {
    await transaction.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for('update');
  });
}
