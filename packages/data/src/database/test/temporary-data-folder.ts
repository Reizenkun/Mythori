import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A creation takes about 3.5 s on Windows; vitest's default of 5 s leaves no margin.
export const DATABASE_TEST_TIMEOUT_MS = 60_000;

// Letters of three scripts and a space, so every database test works under a path the
// programs can only handle when they read and write it as UTF-8.
export const NON_LATIN_FOLDER_NAME = 'αβγ жзи 字';

const roots: string[] = [];

/** A new data folder with a non-Latin name, inside a temporary root that is removed later. */
export async function temporaryDataFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mythori-database-'));
  roots.push(root);
  const dataFolder = join(root, NON_LATIN_FOLDER_NAME);
  await mkdir(dataFolder);
  return dataFolder;
}

/** Removes every temporary root; a removal that fails fails the test. */
export async function removeTemporaryDataFolders(): Promise<void> {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  roots.length = 0;
}
