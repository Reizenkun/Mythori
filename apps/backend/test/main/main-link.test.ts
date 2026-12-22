import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { portLine } from '../../src/tools/port-line.ts';
import {
  entryFolders,
  readPort,
  removeEntryFolders,
  spawnEntry,
  stopEntries,
  waitForStderr,
} from '../start-entry.ts';

const TOKEN = '5'.repeat(64);
const MASTER_KEY = '6'.repeat(64);
const LINKED_LINE = 'backend: the user machine is linked to data\n';

// Node starting the entry from its sources, as long as in the test of the entry's data folder;
// the link then takes two requests on the loopback address.
const ENTRY_START_LIMIT_MS = 180_000;
// Past the limit above, so that a link that never comes fails with what the entry printed.
const TEST_LIMIT_MS = ENTRY_START_LIMIT_MS + 30_000;

type EntryRun = ReturnType<typeof spawnEntry>;

// Made once for the file, before the first test, with the file's own folders.
let launchLine = '';

/** Resolves once the entry says it is linked; rejects with what it printed when it does not. */
async function waitForLink(run: EntryRun): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const printed = `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
      reject(new Error(`the entry told no link within ${ENTRY_START_LIMIT_MS} ms; ${printed}`));
    }, ENTRY_START_LIMIT_MS);
  });
  try {
    await Promise.race([waitForStderr(run, LINKED_LINE), limit]);
  } finally {
    clearTimeout(timer);
  }
}

describe('the user machine in the backend entry', { timeout: TEST_LIMIT_MS }, () => {
  beforeAll(async () => {
    const folders = await entryFolders();
    const launch = { token: TOKEN, windowOrigin: 'http://tauri.localhost', masterKey: MASTER_KEY };
    launchLine = `${JSON.stringify({ ...launch, ...folders })}\n`;
  });
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  });

  // The line is written only after data took the hello and an event of its stream was read.
  test('is linked to data over the socket, and says so in the journal without the token', async () => {
    const run = spawnEntry();
    run.child.stdin.write(launchLine);
    await waitForLink(run);
    const port = await readPort(run);
    expect(run.stdout).toBe(portLine(port));
    // Booleans, so a failure does not print the output that holds the secret.
    expect(run.stderr.includes(TOKEN)).toBe(false);
    expect(run.stderr.includes(MASTER_KEY)).toBe(false);
  });
});
