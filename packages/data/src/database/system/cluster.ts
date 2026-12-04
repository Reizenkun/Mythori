import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runProgram } from '@mythori/system/processes/index.ts';
import type { DatabasePlaces, PostgresPrograms } from '../types/database.ts';
import { makeOwnerOnly } from './access/owner-only.ts';
import { createPassword, renameWhenFree } from './data-folder.ts';

export const DATABASE_USER = 'postgres';
const OWNER_ONLY_FOLDER_MODE = 0o700;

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
