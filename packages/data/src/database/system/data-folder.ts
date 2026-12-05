import { randomBytes } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DatabasePlaces } from '../types/database.ts';
import { makeOwnerOnly } from './access/owner-only.ts';

const PASSWORD_BYTES = 24;
const PASSWORD_FILE_NAME = 'pg-password';
// Only the user who runs the program may read the password.
const PASSWORD_FILE_MODE = 0o600;

// Measured: Windows refuses to rename a folder while any file inside it is open, and a virus
// scanner opens freshly written files; without waiting the first creation would fail.
const RENAME_ATTEMPTS = 10;
const RENAME_RETRY_MS = 200;
const HELD_FILE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** The database's places inside the data folder the user chose. */
export function databasePlaces(dataFolder: string): DatabasePlaces {
  return {
    clusterFolder: join(dataFolder, 'pg'),
    unfinishedClusterFolder: join(dataFolder, 'pg-new'),
    passwordFile: join(dataFolder, PASSWORD_FILE_NAME),
  };
}

/** Renames a file or folder, trying again while something holds a file in it open. */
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

async function removeDraft(draftPath: string): Promise<void> {
  try {
    await rm(draftPath, { force: true });
  } catch {
    // The write's or the move's own error is the one the caller gets.
  }
}

async function writeDraft(draftPath: string, password: string): Promise<void> {
  const handle = await open(draftPath, 'wx', PASSWORD_FILE_MODE);
  try {
    await handle.writeFile(password, 'utf8');
    // On the disk before initdb starts: a power cut after it must not leave a cluster whose
    // password was never kept.
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Writes a new random password in place of the old one and returns it. The unfinished cluster
 * folder must exist and be closed to its owner.
 */
export async function createPassword(places: DatabasePlaces): Promise<string> {
  const password = randomBytes(PASSWORD_BYTES).toString('hex');
  // The draft lies in the unfinished cluster folder: closed to its owner, so the draft is too
  // from its first moment, and cleared by every creation, so a killed one leaves no draft behind.
  // The move puts it in place whole: an older file never holds the new password.
  const draftPath = join(places.unfinishedClusterFolder, PASSWORD_FILE_NAME);
  try {
    await writeDraft(draftPath, password);
    // A file moved out keeps the rights it inherited only until the outer folder changes;
    // rights of its own stay with it.
    await makeOwnerOnly(draftPath);
    await renameWhenFree(draftPath, places.passwordFile);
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
