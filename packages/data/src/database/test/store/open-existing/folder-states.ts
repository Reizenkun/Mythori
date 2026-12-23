import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KILL_DEADLINE_MS, killTree, runProgram } from '@mythori/system/processes/index.ts';
import type { Pool } from 'pg';
import { connect, localPoolConfig } from '../../../store/connect.ts';
import { MIGRATIONS_FOLDER } from '../../../store/migrate.ts';
import { databasePlaces, readPassword } from '../../../system/data-folder.ts';
import { readPostmasterFile, startServerOnFreePort, stopServer } from '../../../system/server.ts';
import { postgresPrograms } from '../../../tools/postgres-programs.ts';
import { temporaryDataFolder } from '../../temporary-data-folder.ts';

const JOURNAL = join('meta', '_journal.json');
/** pg_ctl's own wait, 10 s by its count, is well inside it. */
const PG_CTL_LIMIT_MS = 30_000;
/** The longest an end of a left server takes: pg_ctl's stop, then the kill of what it left. */
export const END_LEFT_SERVER_LIMIT_MS = PG_CTL_LIMIT_MS + KILL_DEADLINE_MS;

interface Journal {
  entries: { tag: string }[];
}

/** Everything in the folder, at any depth: each path with its size and its last change. */
export async function traceOf(folder: string): Promise<Record<string, string>> {
  const trace: Record<string, string> = {};
  const paths = await readdir(folder, { recursive: true });
  for (const path of paths.sort()) {
    const { size, mtimeMs } = await stat(join(folder, path));
    trace[path] = `${size} bytes, changed at ${mtimeMs}`;
  }
  return trace;
}

async function programJournal(): Promise<Journal> {
  return JSON.parse(await readFile(join(MIGRATIONS_FOLDER, JOURNAL), 'utf8'));
}

/** How many migrations the program has, by its journal. */
export async function programMigrations(): Promise<number> {
  const journal = await programJournal();
  return journal.entries.length;
}

/** A folder with all of the program's migrations but the newest one. */
export async function allMigrationsButTheNewest(): Promise<string> {
  const journal = await programJournal();
  const entries = journal.entries.slice(0, -1);
  const folder = await temporaryDataFolder();
  await mkdir(join(folder, 'meta'));
  await writeFile(join(folder, JOURNAL), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), join(folder, `${tag}.sql`));
  }
  return folder;
}

/** Starts the folder's server, gives a pool on it to the work, and stops the server in order. */
export async function onItsServer<T>(
  dataFolder: string,
  work: (pool: Pool) => Promise<T>,
): Promise<T> {
  const programs = await postgresPrograms();
  const places = databasePlaces(dataFolder);
  const password = await readPassword(places);
  const onLog = (): void => {};
  const server = await startServerOnFreePort({
    programs,
    clusterFolder: places.clusterFolder,
    onLog,
  });
  try {
    const pool = await connect(localPoolConfig(server.port, password), onLog);
    try {
      return await work(pool);
    } finally {
      await pool.end();
    }
  } finally {
    await stopServer(programs, server);
  }
}

/**
 * Ends what is left of a server on the folder, if anything: after a failed test, or after the
 * program that started it was killed. The folder is one the test made.
 */
export async function endLeftServer(dataFolder: string): Promise<void> {
  const { clusterFolder } = databasePlaces(dataFolder);
  const file = await readPostmasterFile(clusterFolder);
  if (file === null) {
    return;
  }
  const { pgCtl } = await postgresPrograms();
  const args = ['stop', '-D', clusterFolder, '-m', 'immediate', '-w', '-t', '10'];
  try {
    await runProgram(pgCtl, args, PG_CTL_LIMIT_MS);
  } catch (error) {
    const { startedAtSeconds } = file;
    const canLeaveChildren = process.platform === 'win32' && startedAtSeconds !== null;
    if (!canLeaveChildren) {
      throw error;
    }
    // On Windows a server's main process ends with the program that started it, and pg_ctl has
    // nothing to stop, while a child of it may live on and hold the folder.
    await killTree({
      processId: file.processId,
      spawnedAtMs: startedAtSeconds * 1000,
      isRunning: () => false,
      exitSeenAtMs: () => Date.now(),
    });
  }
}
