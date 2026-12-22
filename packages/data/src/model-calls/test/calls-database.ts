import { randomUUIDv7 } from 'node:crypto';
import type { Database } from '../../database/index.ts';
import type { Claimed } from '../../queue/index.ts';
import { createQueue } from '../../queue/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase } from '../../test-database/index.ts';

/** A lease no test outlives. */
const LEASE_MS = 60_000;

let opened: TestDatabase | undefined;

/**
 * For beforeAll: a migrated database of the test file's own, and `claimNew`, which adds a job of
 * a scope of its own and takes it: an attempt whose calls the log can hold.
 */
export async function openCallsDatabase(): Promise<{
  db: Database;
  workspaceId: string;
  claimNew: () => Promise<Claimed>;
}> {
  opened = await openTestDatabase();
  const { db, workspaceId } = opened;
  const queue = createQueue(db);
  const claimNew = async (): Promise<Claimed> => {
    const id = await queue.enqueue({ workspaceId, kind: 'translate', scope: randomUUIDv7() });
    const claimed = await queue.claim('w', {}, LEASE_MS);
    if (claimed?.job.id !== id) {
      throw new Error(`the claim did not take the new job ${id}`);
    }
    return claimed;
  };
  return { db, workspaceId, claimNew };
}

/** For afterAll: stops the server and removes its folder. */
export async function closeCallsDatabase(): Promise<void> {
  await opened?.close();
}
