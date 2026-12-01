import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabasePlaces, PostgresPrograms } from '../types/database.ts';
import { createPassword } from './data-folder.ts';
import { runProgram } from './run-program.ts';

export const DATABASE_USER = 'postgres';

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

/** Creates the cluster and its password in the data folder. */
export async function createCluster(
  programs: PostgresPrograms,
  places: DatabasePlaces,
): Promise<void> {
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
  await rename(places.unfinishedClusterFolder, places.clusterFolder);
}
