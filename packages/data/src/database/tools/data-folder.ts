import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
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

async function removeDraft(draftPath: string): Promise<void> {
  try {
    await rm(draftPath, { force: true });
  } catch {
    // The write's or the move's own error is the one the caller gets.
  }
}

/** Writes a new random password in place of the old one and returns it. */
export async function createPassword(places: DatabasePlaces): Promise<string> {
  const password = randomBytes(PASSWORD_BYTES).toString('hex');
  // A draft this call creates has its mode from its first moment, and the move puts it in
  // place whole: an older file readable by others never holds the new password.
  const draftPath = `${places.passwordFile}.${randomUUID()}.tmp`;
  try {
    await writeFile(draftPath, password, {
      encoding: 'utf8',
      mode: PASSWORD_FILE_MODE,
      flag: 'wx',
    });
    await rename(draftPath, places.passwordFile);
  } catch (error) {
    await removeDraft(draftPath);
    throw error;
  }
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
