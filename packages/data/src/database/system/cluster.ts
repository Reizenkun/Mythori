import { lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { reasonText, runProgram } from '@mythori/system/processes/index.ts';
import type { DatabasePlaces, PostgresPrograms } from '../types/database.ts';
import { makeOwnerOnly } from './access/owner-only.ts';
import { createPassword, renameWhenFree } from './data-folder.ts';

export const DATABASE_USER = 'postgres';
const OWNER_ONLY_FOLDER_MODE = 0o700;
/** The file PostgreSQL knows a cluster by. */
const VERSION_FILE = 'PG_VERSION';

/** Whether the data folder holds a finished cluster. */
export async function hasCluster(places: DatabasePlaces): Promise<boolean> {
  try {
    await stat(join(places.clusterFolder, VERSION_FILE));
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
    // The entry itself, not what it leads to: a link to a disk that is away is a database out of
    // reach, and a creation over it would replace the password that database still needs.
    await lstat(places.clusterFolder);
    return true;
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return false;
    }
    throw error;
  }
}

/**
 * Rejects when the data folder cannot be read: a file in its place, first of all. Without this
 * look Windows says of what lies under a file that it is not there, and Linux that it is no folder.
 */
async function refuseUnreadableDataFolder(dataFolder: string): Promise<void> {
  try {
    await readdir(dataFolder);
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return;
    }
    throw new Error(`could not read the data folder ${dataFolder}: ${reasonText(error)}`, {
      cause: error,
    });
  }
}

/**
 * Whether the data folder holds a finished cluster, for an opener that never makes one: false only
 * when it has no cluster folder. One without its version file may hold what is left of a
 * database, as a half-restored copy does, so it is refused and not called absent.
 */
export async function hasWholeCluster(places: DatabasePlaces): Promise<boolean> {
  await refuseUnreadableDataFolder(dirname(places.clusterFolder));
  // The folder before its version file: pg appears only whole, so one seen here has the file. The
  // other way round, a creation that ended between the two looks would count as a damaged one.
  if (!(await hasClusterFolder(places))) {
    return false;
  }
  if (await hasCluster(places)) {
    return true;
  }
  throw new Error(
    `the database in ${places.clusterFolder} is not whole: its file ${VERSION_FILE} is missing`,
  );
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
  // Closed before anything is written into it: the password's draft and all that initdb writes
  // inherit its rights from their first moment, whatever the data folder lets others do.
  await mkdir(places.unfinishedClusterFolder, { mode: OWNER_ONLY_FOLDER_MODE });
  await makeOwnerOnly(places.unfinishedClusterFolder);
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
