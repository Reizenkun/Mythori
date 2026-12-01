import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databasePlaces } from '../tools/data-folder.ts';
import { isProcessAlive } from '../tools/kill-tree.ts';
import { readPostmasterFile } from '../tools/server.ts';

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

// Nothing is killed here: the file may be stale, and its process id may belong to an
// unrelated process by now.
async function serverLeftRunning(root: string): Promise<number | null> {
  const places = databasePlaces(join(root, NON_LATIN_FOLDER_NAME));
  const file = await readPostmasterFile(places.clusterFolder);
  if (file === null || !isProcessAlive(file.processId)) {
    return null;
  }
  return file.processId;
}

/**
 * Removes every temporary root; a removal that fails fails the test. A root whose server
 * still runs is kept, and the test fails naming it.
 */
export async function removeTemporaryDataFolders(): Promise<void> {
  const leftRunning: string[] = [];
  for (const root of roots) {
    const processId = await serverLeftRunning(root);
    if (processId !== null) {
      leftRunning.push(
        `a database server (process ${processId}) still runs in ${root}; the test did not stop it`,
      );
      continue;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  roots.length = 0;
  if (leftRunning.length > 0) {
    throw new Error(leftRunning.join('\n'));
  }
}
