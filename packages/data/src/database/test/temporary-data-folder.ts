import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isProcessAlive,
  type ProcessRow,
  readProcessTable,
  reasonText,
  runProgram,
  windowsSystemProgram,
} from '@mythori/system/processes/index.ts';
import { databasePlaces } from '../system/data-folder.ts';
import { readPostmasterFile, SERVER_PATIENCE_MS } from '../system/server.ts';
import type { PostmasterFile } from '../types/database.ts';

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

// One reading of the process table: about 0.3 to 0.5 s on an idle machine, over 3 s under many
// test files.
export const PROCESS_TABLE_LIMIT_MS = 20_000;
// How far past its lock file's start second a server's own creation may lie: the rest of that
// second, which the file cuts off, and 200 ms for a clock set back between the two readings. Both
// are the system's clock, and a process is made before its own first reading of it.
const OWN_START_ALLOWANCE_MS = 1_200;
// How many more times a removal tries what it could not remove, a tenth of a second apart and
// longer each time.
const REMOVAL_RETRIES = 10;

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

/** A root whose lock file names the id of a process that is alive: its server's, or another's. */
interface Suspect {
  root: string;
  file: PostmasterFile;
}

/** Why each kept root was kept, the roots with no server, and why the table was not read, if so. */
interface Judgement {
  kept: string[];
  withoutServer: string[];
  tableError: unknown;
}

// Nothing is killed here: the file may be stale, and its process id may belong to an
// unrelated process by now.
async function suspectIn(root: string): Promise<Suspect | null> {
  const places = databasePlaces(join(root, NON_LATIN_FOLDER_NAME));
  const file = await readPostmasterFile(places.clusterFolder);
  if (file === null || !isProcessAlive(file.processId)) {
    return null;
  }
  return { root, file };
}

/**
 * The row of the process that may be the server the lock file names. Null when no row has its
 * id, or when the one that has was made too late to be that server.
 */
export function serverRowIn(rows: readonly ProcessRow[], file: PostmasterFile): ProcessRow | null {
  const row = rows.find(({ id }) => id === file.processId);
  if (row === undefined) {
    return null;
  }
  if (file.startedAtSeconds === null) {
    return row;
  }
  const tooLateMs = file.startedAtSeconds * 1000 + OWN_START_ALLOWANCE_MS;
  return row.createdMs >= tooLateMs ? null : row;
}

function stillRuns({ root, file }: Suspect): string {
  return `a database server (process ${file.processId}) still runs in ${root}; the test did not stop it`;
}

function evidence(row: ProcessRow, file: PostmasterFile): string {
  const made = row.createdMs === 0 ? 'an unknown time' : `Unix ms ${row.createdMs}`;
  const start =
    file.startedAtSeconds === null
      ? 'no start second'
      : `the start second ${file.startedAtSeconds}`;
  return `that process was made at ${made}, and the lock file names ${start}`;
}

// Windows gives a freed id to a new process at once, so there the id alone does not tell a
// server from a stale lock file; the process's creation time does.
async function judge(suspects: readonly Suspect[]): Promise<Judgement> {
  if (suspects.length === 0 || process.platform !== 'win32') {
    return { kept: suspects.map(stillRuns), withoutServer: [], tableError: null };
  }
  let rows: ProcessRow[];
  try {
    rows = await readProcessTable(PROCESS_TABLE_LIMIT_MS);
  } catch (error) {
    const kept = suspects.map(
      ({ root, file }) =>
        `whether process ${file.processId}, named by the lock file in ${root}, is its database server could not be told: ${reasonText(error)}`,
    );
    return { kept, withoutServer: [], tableError: error };
  }
  const kept: string[] = [];
  const withoutServer: string[] = [];
  for (const suspect of suspects) {
    const row = serverRowIn(rows, suspect.file);
    if (row === null) {
      withoutServer.push(suspect.root);
    } else {
      kept.push(`${stillRuns(suspect)}; ${evidence(row, suspect.file)}`);
    }
  }
  return { kept, withoutServer, tableError: null };
}

/**
 * Throws what failed: nothing for none, one failure as itself, several as one AggregateError
 * whose message holds each reason on a line of its own.
 */
function throwEvery(failures: readonly unknown[]): void {
  if (failures.length === 1) {
    throw failures[0];
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, failures.map(reasonText).join('\n'));
  }
}

/**
 * Removes every temporary root it may, trying again as many times as given, forgets them all, and
 * returns what went wrong.
 */
async function removalFailures(maxRetries: number): Promise<unknown[]> {
  // A folder made while this call waits is left to the next one.
  const examined = [...roots];
  const toRemove: string[] = [];
  const suspects: Suspect[] = [];
  const unread: unknown[] = [];
  for (const root of examined) {
    try {
      const suspect = await suspectIn(root);
      if (suspect === null) {
        toRemove.push(root);
      } else {
        suspects.push(suspect);
      }
    } catch (error) {
      const message = `the lock file in ${root} could not be read: ${reasonText(error)}`;
      unread.push(new Error(message, { cause: error }));
    }
  }
  const { kept, withoutServer, tableError } = await judge(suspects);
  const unremoved: unknown[] = [];
  for (const root of [...toRemove, ...withoutServer]) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries, retryDelay: 100 });
    } catch (error) {
      unremoved.push(error);
    }
  }
  roots.splice(0, examined.length);
  const failures = [...unread, ...unremoved];
  if (kept.length > 0) {
    const cause = tableError === null ? undefined : { cause: tableError };
    failures.unshift(new Error(kept.join('\n'), cause));
  }
  return failures;
}

/**
 * Removes every temporary root; a removal that fails fails the test, and so does a lock file
 * that cannot be read. A root whose server still runs, or may still run when the process table
 * cannot be read, is kept, and the test fails naming it.
 */
export async function removeTemporaryDataFolders(): Promise<void> {
  throwEvery(await removalFailures(REMOVAL_RETRIES));
}

/**
 * Runs each stop in turn, then removes the temporary folders whatever the stops did. A failure
 * does not skip the rest. One failure is thrown as itself, several as one AggregateError.
 */
export async function removeTemporaryDataFoldersAfter(
  ...stops: (() => Promise<unknown> | undefined)[]
): Promise<void> {
  const failures: unknown[] = [];
  for (const stop of stops) {
    try {
      await stop();
    } catch (error) {
      failures.push(error);
    }
  }
  // rm tries again at every level of the tree, so a folder some process still holds takes minutes:
  // after a failed stop that would outlast the hook's limit, and the stop's reason would be lost.
  const maxRetries = failures.length > 0 ? 0 : REMOVAL_RETRIES;
  failures.push(...(await removalFailures(maxRetries)));
  throwEvery(failures);
}
