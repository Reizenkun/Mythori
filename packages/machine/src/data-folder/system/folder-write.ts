import { randomBytes } from 'node:crypto';
import { mkdir, open, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { causeOf } from '../tools/cause.ts';
import type { Made, WriteTry } from '../types/data-folder.ts';
import { writeAndClose } from './write-and-close.ts';

// The random part keeps the name off a file of the user's.
const WRITE_TEST_PREFIX = '.mythori-write-test-';
const WRITE_TEST_RANDOM_BYTES = 8;
// Data, not only a name: a folder that takes a file's name but not its data is refused.
const WRITE_TEST_TEXT = 'x'.repeat(4096);

/** Makes a full, normalised folder and the folders above it that do not stand yet. */
export async function makeFolder(folder: string): Promise<Made> {
  try {
    const first = await mkdir(folder, { recursive: true });
    if (first === undefined) {
      return { ok: true, firstMade: null };
    }
    return { ok: true, firstMade: asWritten(first, folder) };
  } catch (error) {
    return { ok: false, cause: causeOf(error) };
  }
}

// Measured: on Windows mkdir tells the first folder it made with the prefix it put before the
// path, as \\?\C:\a for C:\a\b; the rest is the folder's own text, in its own letter case.
function asWritten(first: string, folder: string): string {
  const prefixLength = path.toNamespacedPath(folder).length - folder.length;
  return first.slice(prefixLength);
}

/** Whether a file with data can be made in the folder: makes and writes one, then removes it. */
export async function tryWrite(folder: string): Promise<WriteTry> {
  const name = `${WRITE_TEST_PREFIX}${randomBytes(WRITE_TEST_RANDOM_BYTES).toString('hex')}`;
  try {
    await makeAndRemove(path.join(folder, name));
    return { ok: true };
  } catch (error) {
    return { ok: false, cause: causeOf(error) };
  }
}

// The removal is set before the open, so a write or a close that fails still takes the file away.
// Only a file this call made is removed: 'wx' fails on one that stood.
async function makeAndRemove(file: string): Promise<void> {
  let isMade = false;
  try {
    const handle = await open(file, 'wx');
    isMade = true;
    await writeAndClose(handle, WRITE_TEST_TEXT);
  } finally {
    if (isMade) {
      await unlink(file);
    }
  }
}

/**
 * Removes the folders a call of makeFolder made, from the deepest up to the first one made, each
 * only while it is empty. The first that does not go ends the walk: it and those above it stay.
 */
export async function removeMade(folder: string, firstMade: string): Promise<void> {
  let current = folder;
  // A folder above the first one made has a shorter path, so the walk never reaches one that
  // stood before the call.
  while (current.length >= firstMade.length) {
    const isRemoved = await removeIfEmpty(current);
    if (!isRemoved) {
      return;
    }
    current = path.dirname(current);
  }
}

async function removeIfEmpty(folder: string): Promise<boolean> {
  try {
    await rmdir(folder);
    return true;
  } catch {
    // Something lies in it, or holds it: the folder stays with what it holds.
    return false;
  }
}
