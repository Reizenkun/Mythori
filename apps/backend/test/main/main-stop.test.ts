import { fileURLToPath } from 'node:url';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { portLine } from '../../src/tools/port-line.ts';
import { openEventStream } from '../event-stream.ts';
import {
  entryFolders,
  exitWithin,
  portWithin,
  removeEntryFolders,
  spawnEntry,
  stderrWithin,
  stopEntries,
} from '../start-entry.ts';

const TOKEN = 'e'.repeat(64);
const MASTER_KEY = '7'.repeat(64);
const PRELOAD = fileURLToPath(new URL('./stop-preload.ts', import.meta.url));
const LAST_LINE_PRELOAD = fileURLToPath(new URL('./last-line-preload.ts', import.meta.url));
// The text test/main/stop-preload.ts fails the close with. It is not imported here: loading it
// breaks the close of every server of the process that loads it.
const CLOSE_FAILURE = 'close-failure-2b7d';

const UNKNOWN_LINE = 'backend: a line on standard input that is not the stop line was ignored\n';
const INPUT_ENDED = 'backend: standard input ended; a stop can no longer be asked\n';
const STOP_ASKED = 'backend: stop asked\n';
const LOOP_AND_DATABASE_CLOSED =
  "backend: stop: the queue's loop is closed\n" + 'backend: stop: the database is closed\n';
const ALL_CLOSED = `backend: stop: the listener is closed\n${LOOP_AND_DATABASE_CLOSED}`;
const STOPPED_IN_ORDER = `${ALL_CLOSED}backend: stopped in order\n`;
const STOPPED_NOT_IN_ORDER =
  `backend: stop: the listener failed: ${CLOSE_FAILURE}\n${LOOP_AND_DATABASE_CLOSED}` +
  'backend: stopped, not in order\n';

// Node starting the entry from its sources, as long as in the test of the data folder's routes:
// about 54 s were measured for one start on a machine under full load.
const START_LIMIT_MS = 180_000;
// A request on the loopback address, or a line of the entry's journal.
const ANSWER_LIMIT_MS = 30_000;
const STREAM_LIMIT_MS = 30_000;
// The stop's own limits together, and room for a busy machine.
const EXIT_LIMIT_MS = 60_000;
// Above the sum of the limits, so that a named limit ends a wait before the test's own timeout.
const TEST_LIMIT_MS =
  START_LIMIT_MS + 2 * ANSWER_LIMIT_MS + STREAM_LIMIT_MS + EXIT_LIMIT_MS + 30_000;

type EntryRun = ReturnType<typeof spawnEntry>;

// Made once for the file, before the first test; no database is chosen in them.
let launchLine = '';

async function startEntry(preload?: string): Promise<{ run: EntryRun; port: number }> {
  const run = spawnEntry({ preload });
  run.child.stdin.write(launchLine);
  const port = await portWithin(run, START_LIMIT_MS);
  return { run, port };
}

function askHealth(port: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/health`, {
    headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
  });
}

/** Waits for the entry's exit, then judges its code, its whole standard error and its last lines. */
async function expectStopped(run: EntryRun, exitCode: number, lastLines: string): Promise<void> {
  expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(exitCode);
  // Booleans, so a failure does not print the output that holds the secret.
  expect(run.stderr.includes(TOKEN)).toBe(false);
  expect(run.stderr.includes(MASTER_KEY)).toBe(false);
  // From the first line of the stop to the end: nothing is written between or after.
  expect(run.stderr.slice(run.stderr.indexOf(STOP_ASKED))).toBe(`${STOP_ASKED}${lastLines}`);
}

describe('a stop asked on standard input of the backend entry', { timeout: TEST_LIMIT_MS }, () => {
  beforeAll(async () => {
    const folders = await entryFolders();
    const launch = { token: TOKEN, windowOrigin: 'http://tauri.localhost', masterKey: MASTER_KEY };
    launchLine = `${JSON.stringify({ ...launch, ...folders })}\n`;
  }, ANSWER_LIMIT_MS);
  afterEach(stopEntries, EXIT_LIMIT_MS);
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  }, EXIT_LIMIT_MS);

  test('closes the listener under an open event stream, then the database, and exits with 0', async () => {
    const { run, port } = await startEntry();
    const stream = await openEventStream(port, TOKEN, STREAM_LIMIT_MS);
    expect(stream.status).toBe(200);
    expect(stream.isClosed()).toBe(false);
    run.child.stdin.write('stop\n');
    await expectStopped(run, 0, STOPPED_IN_ORDER);
    await stream.closedWithin(ANSWER_LIMIT_MS);
  });

  test('takes a stop line written together with the launch line, once it has started', async () => {
    const run = spawnEntry();
    run.child.stdin.write(`${launchLine}stop\n`);
    const port = await portWithin(run, START_LIMIT_MS);
    await expectStopped(run, 0, STOPPED_IN_ORDER);
    expect(run.stdout).toBe(portLine(port));
  });

  test('goes on after an unknown line, and stops at the stop line after it', async () => {
    const { run, port } = await startEntry();
    run.child.stdin.write('go\n');
    await stderrWithin(run, UNKNOWN_LINE, ANSWER_LIMIT_MS);
    const answer = await askHealth(port);
    expect(answer.status).toBe(200);
    run.child.stdin.write('stop\n');
    await expectStopped(run, 0, STOPPED_IN_ORDER);
  });

  test('stops when its input ends right after the stop line, and does not tell of the end', async () => {
    const { run } = await startEntry();
    run.child.stdin.end('stop\n');
    await expectStopped(run, 0, STOPPED_IN_ORDER);
    expect(run.stderr).not.toContain('standard input ended');
  });

  test('tells of an input that ends with the launch line, and keeps running', async () => {
    const run = spawnEntry();
    run.child.stdin.end(launchLine);
    const port = await portWithin(run, START_LIMIT_MS);
    await stderrWithin(run, INPUT_ENDED, ANSWER_LIMIT_MS);
    const answer = await askHealth(port);
    expect(answer.status).toBe(200);
    expect(run.child.exitCode).toBeNull();
    expect(run.child.signalCode).toBeNull();
    // Read only now, so that a second line had the time of a request to come.
    expect(run.stderr.split(INPUT_ENDED)).toHaveLength(2);
  });

  test('closes the database also when the listener fails to close, and exits with 75', async () => {
    const { run } = await startEntry(PRELOAD);
    run.child.stdin.write('stop\n');
    await expectStopped(run, 75, STOPPED_NOT_IN_ORDER);
  });

  // The stream tells of no error here, so the code does not come from its `error` event. The
  // write's callback and its limit both end with this code: the unit rows of stop.test.ts tell
  // the two apart.
  test("exits with 74 when the journal fails at the stop's last line", async () => {
    const { run } = await startEntry(LAST_LINE_PRELOAD);
    run.child.stdin.write('stop\n');
    await expectStopped(run, 74, ALL_CLOSED);
  });
});
