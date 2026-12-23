import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openExistingLocalDatabase, openLocalDatabase } from '../../../store/open.ts';
import type { LocalDatabase } from '../../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../../temporary-data-folder.ts';
import { END_LEFT_SERVER_LIMIT_MS, endLeftServer } from './folder-states.ts';

const OPENER_PATH = fileURLToPath(new URL('./killed-opener.ts', import.meta.url));

/** How long the opener may take to say its row is written: Node's start, the open, the write. */
const ROW_WAIT_MS = 60_000;
/** How long the killed opener may take to be gone. */
const EXIT_WAIT_MS = 30_000;
// The test's waits come one after the other, and the last open may take its own time.
const KILL_TEST_TIMEOUT_MS =
  ROW_WAIT_MS + EXIT_WAIT_MS + END_LEFT_SERVER_LIMIT_MS + DATABASE_TEST_TIMEOUT_MS;

let dataFolder: string;
let opener: ChildProcessWithoutNullStreams | null = null;
let last: LocalDatabase | null = null;

/** Waits until the opener says its row is written; an opener that ends first is the wait's error. */
async function rowWritten(started: ChildProcessWithoutNullStreams): Promise<void> {
  const signal = AbortSignal.timeout(ROW_WAIT_MS);
  let stderr = '';
  started.stderr.setEncoding('utf8');
  started.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const ended = once(started, 'close', { signal }).then(([code]) => {
    throw new Error(`the opener ended with code ${code} before its row was written:\n${stderr}`);
  });
  await Promise.race([once(started.stdout, 'data', { signal }), ended]);
}

beforeAll(async () => {
  dataFolder = await temporaryDataFolder();
  const program = await openLocalDatabase({ dataFolder, onLog: () => {} });
  try {
    await program.db.execute(sql`create table kept (id integer primary key)`);
    await program.db.execute(sql`insert into kept values (1)`);
  } finally {
    await program.close();
  }
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  opener?.kill('SIGKILL');
  await removeTemporaryDataFoldersAfter(
    () => last?.close(),
    () => endLeftServer(dataFolder),
  );
}, DATABASE_TEST_TIMEOUT_MS);

test(
  'an opener killed outright commits nothing, and the folder opens once its server is ended',
  async () => {
    opener = spawn(process.execPath, [OPENER_PATH, dataFolder], {
      stdio: 'pipe',
      windowsHide: true,
    });
    await rowWritten(opener);
    const gone = once(opener, 'exit', { signal: AbortSignal.timeout(EXIT_WAIT_MS) });
    opener.kill('SIGKILL');
    await gone;
    // What is left of its server holds the folder until it is ended, as a user would have to.
    await endLeftServer(dataFolder);
    const open = await openExistingLocalDatabase({
      dataFolder,
      onLog: () => {},
      bringForward: false,
    });
    if (open.kind !== 'opened') {
      throw new Error(`the database was not opened: ${JSON.stringify(open)}`);
    }
    last = open.database;
    const kept = await last.db.execute(sql`select id from kept order by id`);
    expect(kept.rows).toEqual([{ id: 1 }]);
  },
  KILL_TEST_TIMEOUT_MS,
);
