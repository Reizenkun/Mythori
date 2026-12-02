import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databasePlaces } from '../tools/data-folder.ts';
import { isProcessAlive } from '../tools/kill-tree.ts';
import { runProgram, windowsSystemProgram } from '../tools/run-program.ts';
import { readPostmasterFile, SERVER_PATIENCE_MS } from '../tools/server.ts';

// Longer than a start or a stop can wait by itself: a hung start or stop in a test must end
// with the tool's own reason, not as a test that timed out.
const TEST_MARGIN_MS = 30_000;
export const DATABASE_TEST_TIMEOUT_MS = SERVER_PATIENCE_MS + TEST_MARGIN_MS;

// Letters of three scripts and a space, so every database test works under a path the
// programs can only handle when they read and write it as UTF-8.
export const NON_LATIN_FOLDER_NAME = 'αβγ жзи 字';

/** The Users group, by SID for icacls, since its name differs by the system's language. */
export const USERS_SID = '*S-1-5-32-545';
// How an access list names the Users group: an entry for it lets every user of the machine in.
export const USERS_ENTRY = ';BU)';

const roots: string[] = [];

/** A new data folder with a non-Latin name, inside a temporary root that is removed later. */
export async function temporaryDataFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mythori-database-'));
  roots.push(root);
  const dataFolder = join(root, NON_LATIN_FOLDER_NAME);
  await mkdir(dataFolder);
  return dataFolder;
}

/**
 * A data folder on which every user of the machine may read, as a careless one would be; on
 * Windows only, where a new file takes its folder's rights. Users by SID, since its name
 * differs by the system's language.
 */
export async function temporaryDataFolderReadableByUsers(): Promise<string> {
  const dataFolder = await temporaryDataFolder();
  const icacls = windowsSystemProgram('icacls.exe');
  await runProgram(icacls, [dataFolder, '/grant', `${USERS_SID}:(OI)(CI)RX`]);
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
