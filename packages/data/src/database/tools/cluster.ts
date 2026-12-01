import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DatabasePlaces, PostgresPrograms } from '../types/database.ts';
import { createPassword } from './data-folder.ts';
import { runProgram } from './run-program.ts';

export const DATABASE_USER = 'postgres';

// Measured: Windows refuses to rename a folder while any file inside it is open, and a virus
// scanner opens freshly written files; without waiting the first creation would fail.
const RENAME_ATTEMPTS = 10;
const RENAME_RETRY_MS = 200;
const HELD_FILE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Renames a folder, trying again while something holds a file inside it open. */
export async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      const isHeld = HELD_FILE_CODES.has(code);
      if (!isHeld || attempt >= RENAME_ATTEMPTS) {
        throw error;
      }
    }
    await delay(RENAME_RETRY_MS);
  }
}

/** Whether the data folder holds a finished cluster. */
export async function hasCluster(places: DatabasePlaces): Promise<boolean> {
  try {
    await stat(join(places.clusterFolder, 'PG_VERSION'));
    return true;
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return false;
    }
    throw error;
  }
}

async function hasClusterFolder(places: DatabasePlaces): Promise<boolean> {
  try {
    await stat(places.clusterFolder);
    return true;
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return false;
    }
    throw error;
  }
}

/** Creates the cluster and its password in the data folder; refuses one that has a cluster folder. */
export async function createCluster(
  programs: PostgresPrograms,
  places: DatabasePlaces,
): Promise<void> {
  // The password beside an existing pg belongs to that cluster. A password written for a
  // creation that then fails belongs to no cluster, because pg appears only whole.
  if (await hasClusterFolder(places)) {
    throw new Error(
      `a cluster is created only where there is none, and this folder exists: ${places.clusterFolder}`,
    );
  }
  await rm(places.unfinishedClusterFolder, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
  await createPassword(places);
  await runProgram(programs.initdb, [
    `--pgdata=${places.unfinishedClusterFolder}`,
    '--auth=scram-sha-256',
    `--username=${DATABASE_USER}`,
    `--pwfile=${places.passwordFile}`,
    '--encoding=UTF8',
    '--locale=C',
  ]);
  // A process killed during the first start leaves only pg-new, which the next creation
  // replaces; pg appears only whole.
  await renameWhenFree(places.unfinishedClusterFolder, places.clusterFolder);
}
