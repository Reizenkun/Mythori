import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { reasonText } from '@mythori/system/processes/index.ts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { CONNECTION_WAIT_MS, QUICK_READ_LIMIT_MS } from '../../../store/connect.ts';
import { openExistingLocalDatabase, openLocalDatabase } from '../../../store/open.ts';
import { SERVER_PATIENCE_MS } from '../../../system/server.ts';
import type { LocalDatabase } from '../../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../../temporary-data-folder.ts';
import { END_LEFT_SERVER_LIMIT_MS, endLeftServer } from './folder-states.ts';

const OPENER_PATH = fileURLToPath(new URL('./killed-opener.ts', import.meta.url));

/** How long Node may take to start the opener from its source. */
const NODE_START_MS = 30_000;
/** How many reads the open sends, each with the limit of a quick read. */
const OPEN_READS = 3;
/** How long the statements with no limit of their own may take: the account, the row. */
const STATEMENTS_MS = 30_000;
// The steps come one after the other, and each ends by its own limit first: a start that hangs
// tells why, and has taken its server down, before the wait for the row runs out.
const ROW_WAIT_MS =
  NODE_START_MS +
  SERVER_PATIENCE_MS +
  CONNECTION_WAIT_MS +
  OPEN_READS * QUICK_READ_LIMIT_MS +
  STATEMENTS_MS;
/** How long the killed opener may take to be gone. */
const EXIT_WAIT_MS = 30_000;
// The test's waits come one after the other, and the last open may take its own time.
const KILL_TEST_TIMEOUT_MS =
  ROW_WAIT_MS + EXIT_WAIT_MS + END_LEFT_SERVER_LIMIT_MS + DATABASE_TEST_TIMEOUT_MS;

let dataFolder: string;
let opener: ChildProcessWithoutNullStreams | null = null;
let last: LocalDatabase | null = null;

/** Waits until the opener says its row is written; a failure shows what the opener printed. */
async function rowWritten(started: ChildProcessWithoutNullStreams): Promise<void> {
  const limit = AbortSignal.timeout(ROW_WAIT_MS);
  let printed = '';
  started.stderr.setEncoding('utf8');
  started.stderr.on('data', (chunk: string) => {
    printed += chunk;
  });
  const ended = once(started, 'close', { signal: limit }).then(([code]) => {
    throw new Error(`it ended with code ${code}`);
  });
  try {
    await Promise.race([once(started.stdout, 'data', { signal: limit }), ended]);
  } catch (error) {
    const reason = limit.aborted ? `it said nothing in ${ROW_WAIT_MS} ms` : reasonText(error);
    throw new Error(`the opener did not write its row: ${reason}; what it printed:\n${printed}`, {
      cause: error,
    });
  }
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
}, DATABASE_TEST_TIMEOUT_MS + END_LEFT_SERVER_LIMIT_MS);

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
