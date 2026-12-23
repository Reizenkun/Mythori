import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SERVER_PATIENCE_MS } from '@mythori/data/database/index.ts';
import { LOCATION_PATH, locationAnswer } from '@mythori/shared/contract/location.ts';
import { RUN_PATH, runSnapshot, runStateAnswer } from '@mythori/shared/contract/run-api.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import {
  isProcessAlive,
  KILL_DEADLINE_MS,
  plainWholeNumber,
} from '@mythori/system/processes/index.ts';
import { afterAll, expect, test } from 'vitest';
import {
  endEntryTree,
  entryFolders,
  exitWithin,
  portWithin,
  removeEntryFolders,
  spawnEntry,
  stderrWithin,
} from '../start-entry.ts';

const TOKEN = 'b'.repeat(64);
const MASTER_KEY = '8'.repeat(64);
const POSTMASTER_FILE = 'postmaster.pid';
const LINKED = 'backend: the user machine is linked to data\n';
const NOT_LINKED = 'is not linked to data';
const STOP_ASKED = 'backend: stop asked\n';
const LOOP_CLOSED = "backend: stop: the queue's loop is closed\n";
const DATABASE_CLOSED = 'backend: stop: the database is closed\n';
const STOPPED_IN_ORDER = 'backend: stopped in order\n';
// What PostgreSQL says at its start of the stop before it: one of the two.
const SHUT_DOWN_LINE = 'database system was shut down at';
const RECOVERY_LINE = 'automatic recovery in progress';

// Node starting the entry from its sources: about 54 s were measured for one start on a machine
// under full load.
const START_LIMIT_MS = 180_000;
// The folder's check, initdb, the server's start and the migrations, none of which the test
// controls: as long as the database's own code waits for a start or a stop.
const OPENING_LIMIT_MS = SERVER_PATIENCE_MS;
const POLL_MS = 100;
// A request on the loopback address; a choice waits for its check and its record 25 s at most.
const ANSWER_LIMIT_MS = 30_000;
// The stop's own limits together, and room for a busy machine.
const EXIT_LIMIT_MS = 60_000;
// A run with no job ends at a pass of the loop, and passes come 2 s apart once the loop leads,
// which it tries from the opening on: seconds on a quiet machine.
const RUN_END_LIMIT_MS = 60_000;
const MARGIN_MS = 60_000;
// Two starts, each with its opening, its link to data and its stop, so that a named limit ends a
// wait before the test's own timeout. The link has the start's limit. And once a run: the answer
// to its start, its end, and the answer of the last snapshot.
const TEST_LIMIT_MS =
  2 * (2 * START_LIMIT_MS + OPENING_LIMIT_MS + EXIT_LIMIT_MS) +
  2 * ANSWER_LIMIT_MS +
  RUN_END_LIMIT_MS +
  MARGIN_MS;
// How long a server whose entry was killed may take to end after it.
const SERVER_GONE_LIMIT_MS = 30_000;
const CLEANUP_LIMIT_MS = 2 * KILL_DEADLINE_MS + MARGIN_MS;

type EntryRun = ReturnType<typeof spawnEntry>;

const entries: EntryRun[] = [];
// The folder the test keeps its database in, noted before the first entry starts.
let dataFolder: string | null = null;

// In place before the first entry starts, so a failure anywhere leaves no entry and no server.
afterAll(async () => {
  const ends = await Promise.allSettled(entries.map(endEntryTree));
  if (dataFolder !== null) {
    await expectNoServerLeft(dataFolder);
  }
  await removeEntryFolders();
  for (const end of ends) {
    if (end.status === 'rejected') {
      throw end.reason;
    }
  }
}, CLEANUP_LIMIT_MS);

/**
 * Fails when a server still runs in the folder after its entry's tree was ended, naming it. A
 * file it left behind is no server: a killed one cannot remove it.
 */
async function expectNoServerLeft(folder: string): Promise<void> {
  const deadline = Date.now() + SERVER_GONE_LIMIT_MS;
  for (const path of await postmasterFiles(folder)) {
    const [firstLine] = (await readFile(path, 'utf8')).split('\n');
    const processId = plainWholeNumber(firstLine);
    if (processId === null) {
      throw new Error(`${path} names no process, so its server is not proven gone`);
    }
    while (isProcessAlive(processId)) {
      if (Date.now() > deadline) {
        throw new Error(`a database server (process ${processId}) still runs in ${folder}`);
      }
      await delay(POLL_MS);
    }
  }
}

/**
 * Every postmaster.pid under the folder; none when the folder itself is missing. A folder that
 * changed while it was read, or that cannot be looked at, is an error and no "none".
 */
async function postmasterFiles(folder: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder, { recursive: true });
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
    await expectMissing(folder, error);
    return [];
  }
  return names
    .filter((name) => basename(name) === POSTMASTER_FILE)
    .map((name) => join(folder, name));
}

/** Rejects unless the folder itself is missing, which is then why its reading failed. */
async function expectMissing(folder: string, readError: unknown): Promise<void> {
  try {
    await stat(folder);
  } catch (error) {
    if (isMissing(error)) {
      return;
    }
    throw error;
  }
  throw new Error(`${folder} changed while it was read`, { cause: readError });
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Starts the entry and gives the address of its location route. */
async function startEntry(launchLine: string): Promise<{ run: EntryRun; url: string }> {
  const run = spawnEntry({ hasOwnGroup: true });
  entries.push(run);
  run.child.stdin.write(launchLine);
  const port = await portWithin(run, START_LIMIT_MS);
  return { run, url: `http://127.0.0.1:${port}${LOCATION_PATH}` };
}

async function askLocation(url: string, folder?: string): Promise<LocationAnswer> {
  const isChoice = folder !== undefined;
  const answer = await fetch(url, {
    method: isChoice ? 'POST' : 'GET',
    headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
    body: isChoice ? JSON.stringify({ folder }) : undefined,
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
  });
  expect(answer.status).toBe(200);
  return locationAnswer.parse(await answer.json());
}

/** Asks where the data folder stands until its database no longer opens. */
async function untilOpened(run: EntryRun, url: string): Promise<LocationAnswer> {
  const deadline = Date.now() + OPENING_LIMIT_MS;
  for (;;) {
    const answer = await askLocation(url);
    if (answer.state !== 'opening') {
      return answer;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `the database still opens after ${OPENING_LIMIT_MS} ms; stderr:\n${run.stderr}`,
      );
    }
    await delay(POLL_MS);
  }
}

/** One request to a route of the run, under the launch token and ANSWER_LIMIT_MS: the body of a 200. */
async function askRunRoute(run: EntryRun, method: 'GET' | 'POST', url: URL): Promise<unknown> {
  const asked = `${method} ${url.pathname}`;
  let status: number;
  let text: string;
  try {
    const answer = await fetch(url, {
      method,
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    status = answer.status;
    text = await answer.text();
  } catch (error) {
    throw new Error(`${asked} got no answer; stderr:\n${run.stderr}`, { cause: error });
  }
  if (status !== 200) {
    throw new Error(`${asked} answered ${status}: ${text}; stderr:\n${run.stderr}`);
  }
  return JSON.parse(text);
}

/**
 * Starts a run and resolves once the snapshot shows that very run ended, with no job: only the
 * queue's loop ends a run.
 */
async function runEndsByLoop(run: EntryRun, locationUrl: string): Promise<void> {
  const started = await askRunRoute(run, 'POST', new URL(`${RUN_PATH}/start`, locationUrl));
  const { runId } = runStateAnswer.parse(started);
  // Read after the answer, so the request's way to the server is not inside the limit.
  const deadline = Date.now() + RUN_END_LIMIT_MS;
  for (;;) {
    const answer = await askRunRoute(run, 'GET', new URL(RUN_PATH, locationUrl));
    const snapshot = runSnapshot.parse(answer);
    if (snapshot.run?.id === runId && snapshot.run.state === 'ended') {
      expect(snapshot.run.report.jobs).toBe(0);
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `run ${runId} had not ended ${RUN_END_LIMIT_MS} ms after its start was answered; ` +
          `its snapshot: ${JSON.stringify(snapshot)}; stderr:\n${run.stderr}`,
      );
    }
    await delay(POLL_MS);
  }
}

/** Asks for the stop and resolves once the entry has exited and its output is read whole. */
async function stopInOrder(run: EntryRun): Promise<void> {
  // The stop is to find a link at work: only such a link could take the listener's close for a
  // break. Its first try may have failed, so only what stands after the stop's line is judged.
  await stderrWithin(run, LINKED, START_LIMIT_MS);
  run.child.stdin.write('stop\n');
  expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(0);
  expect(run.stderr).toContain(STOP_ASKED);
  expect(run.stderr.slice(run.stderr.indexOf(STOP_ASKED))).not.toContain(NOT_LINKED);
  expect(run.stderr).toContain(DATABASE_CLOSED);
  // PostgreSQL's own lines come between the two. The exit code 0 says that the database's close
  // found every connection given back, the one the loop held its lead by among them: the run's end
  // before the stop shows that the loop led.
  const [beforeDatabase = ''] = run.stderr.split(DATABASE_CLOSED);
  expect(beforeDatabase).toContain(LOOP_CLOSED);
  expect(run.stderr.endsWith(STOPPED_IN_ORDER)).toBe(true);
}

test('a stop asked on standard input closes the database, and the next start needs no recovery', {
  timeout: TEST_LIMIT_MS,
}, async () => {
  const folders = await entryFolders();
  const folder = join(dirname(folders.programFolder), 'chosen');
  dataFolder = folder;
  const launch = { token: TOKEN, windowOrigin: 'http://tauri.localhost', masterKey: MASTER_KEY };
  const launchLine = `${JSON.stringify({ ...launch, ...folders })}\n`;

  const first = await startEntry(launchLine);
  expect(await askLocation(first.url, folder)).toEqual({ state: 'opening', folder });
  expect(await untilOpened(first.run, first.url)).toEqual({ state: 'ready', folder });
  await runEndsByLoop(first.run, first.url);
  expect(await postmasterFiles(folder)).toHaveLength(1);

  await stopInOrder(first.run);
  expect(await postmasterFiles(folder)).toEqual([]);

  const second = await startEntry(launchLine);
  expect(await untilOpened(second.run, second.url)).toEqual({ state: 'ready', folder });
  await stopInOrder(second.run);
  // Judged only now, on an output gathered whole: the line that must be there shows that
  // PostgreSQL's own words were read, so the other one's absence says something.
  expect(second.run.stderr).toContain(SHUT_DOWN_LINE);
  expect(second.run.stderr).not.toContain(RECOVERY_LINE);
});
