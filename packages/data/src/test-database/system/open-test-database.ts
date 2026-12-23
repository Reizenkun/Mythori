import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalDatabase } from '../../database/index.ts';
import { CONNECTION_WAIT_MS, openLocalDatabase, SERVER_PATIENCE_MS } from '../../database/index.ts';
import { reasonOf } from '../../errors/index.ts';
import type { TestDatabase } from '../types/test-database.ts';

// Longer than a start or a stop of the server can wait by itself: a hung one must end with its
// own reason, not as a test that timed out.
const TEST_MARGIN_MS = 30_000;
/** The timeout of the hooks that open and close a test database. */
export const TEST_DATABASE_TIMEOUT_MS = SERVER_PATIENCE_MS + TEST_MARGIN_MS;
/**
 * The timeout of a hook that empties tables or writes rows of a test database already open: past
 * the pool's own wait for a connection, so that a pool with none free is told by the pool and not
 * as a hook that timed out. A row an earlier test holds with heldLock and nobody lets go is held
 * 30 s at most by its usual limits, which is under it.
 */
export const TEST_ROWS_TIMEOUT_MS = CONNECTION_WAIT_MS + TEST_MARGIN_MS;

const FOLDER_PREFIX = 'mythori-test-database-';
// A server that has just stopped may still hold a file of its folder for a moment on Windows.
const REMOVE_RETRIES = 10;
const REMOVE_RETRY_DELAY_MS = 100;

async function removeFolder(dataFolder: string): Promise<void> {
  try {
    await rm(dataFolder, {
      recursive: true,
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  } catch (error) {
    const reason = reasonOf(error);
    throw new Error(`could not remove the test database's folder ${dataFolder}: ${reason}`, {
      cause: error,
    });
  }
}

/** The local database in the folder; when it cannot be opened, the folder is removed. */
async function openIn(dataFolder: string): Promise<LocalDatabase> {
  try {
    return await openLocalDatabase({ dataFolder, onLog: () => {} });
  } catch (error) {
    try {
      await removeFolder(dataFolder);
    } catch (removeError) {
      throw new Error(`${reasonOf(error)}; and ${reasonOf(removeError)}`, { cause: error });
    }
    throw error;
  }
}

/**
 * A migrated database on a server of its own, in a new temporary folder, with the one user and
 * workspace of a local database: one for each test file that needs the tables.
 */
export async function openTestDatabase(): Promise<TestDatabase> {
  const dataFolder = await mkdtemp(join(tmpdir(), FOLDER_PREFIX));
  const database = await openIn(dataFolder);
  const close = async (): Promise<void> => {
    try {
      await database.close();
    } catch (error) {
      const reason = reasonOf(error);
      throw new Error(
        `the test database was not closed in order, so its folder ${dataFolder} is left: ${reason}`,
        {
          cause: error,
        },
      );
    }
    await removeFolder(dataFolder);
  };
  return {
    db: database.db,
    userId: database.account.userId,
    workspaceId: database.account.workspaceId,
    dataFolder,
    close,
  };
}
