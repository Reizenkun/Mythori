import { randomBytes } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabasePlaces } from '../types/database.ts';

const PASSWORD_BYTES = 24;
// Only the user who runs the program may read the password.
const PASSWORD_FILE_MODE = 0o600;

/** The database's places inside the data folder the user chose. */
export function databasePlaces(dataFolder: string): DatabasePlaces {
  return {
    clusterFolder: join(dataFolder, 'pg'),
    unfinishedClusterFolder: join(dataFolder, 'pg-new'),
    passwordFile: join(dataFolder, 'pg-password'),
  };
}

/** Writes a new random password over the old one and returns it. */
export async function createPassword(places: DatabasePlaces): Promise<string> {
  const password = randomBytes(PASSWORD_BYTES).toString('hex');
  await writeFile(places.passwordFile, password, { encoding: 'utf8', mode: PASSWORD_FILE_MODE });
  // writeFile gives the mode only to a file it creates; an older file keeps its own.
  await chmod(places.passwordFile, PASSWORD_FILE_MODE);
  return password;
}

/** The password the cluster was created with. */
export async function readPassword(places: DatabasePlaces): Promise<string> {
  let text: string;
  try {
    text = await readFile(places.passwordFile, 'utf8');
  } catch (error) {
    throw new Error(`could not read the database password: ${places.passwordFile}`, {
      cause: error,
    });
  }
  const password = text.trim();
  if (password === '') {
    throw new Error(`the database password file is empty: ${places.passwordFile}`);
  }
  return password;
}
