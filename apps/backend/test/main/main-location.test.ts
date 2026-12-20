import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  MAX_DATA_FOLDER_LENGTH,
  RUNTIME_FOLDER,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import { LOCATION_NEEDED, LOCATION_PATH } from '@mythori/shared/contract/location.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import {
  entryFolders,
  readPort,
  removeEntryFolders,
  spawnEntry,
  stopEntries,
} from '../start-entry.ts';

const TOKEN = 'a'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const MASTER_KEY = '3'.repeat(64);

// Node starting the entry from its sources, and the entry reading the record before it listens.
// Measured: about 54 s for one start beside two busy loops per logical processor and six other
// test files. A start that gives no port by then fails with what it printed.
const ENTRY_START_LIMIT_MS = 180_000;
// A request on the loopback address, as long as in the test of the real database.
const ANSWER_LIMIT_MS = 30_000;
// The start and the requests, each with its own limit, so that a named limit ends a wait before
// the test's own timeout can.
const TEST_LIMIT_MS = ENTRY_START_LIMIT_MS + 6 * ANSWER_LIMIT_MS + 30_000;

interface Folders {
  serviceFolder: string;
  programFolder: string;
}

/** Starts the entry on the folders; rejects with what it printed when no port comes in time. */
async function startEntryWithin(folders: Folders): Promise<string> {
  const run = spawnEntry();
  const launch = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, masterKey: MASTER_KEY, ...folders };
  run.child.stdin.write(`${JSON.stringify(launch)}\n`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const printed = `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
      reject(new Error(`the entry gave no port within ${ENTRY_START_LIMIT_MS} ms; ${printed}`));
    }, ENTRY_START_LIMIT_MS);
  });
  try {
    const port = await Promise.race([readPort(run), limit]);
    return `http://127.0.0.1:${port}`;
  } finally {
    clearTimeout(timer);
  }
}

function ask(base: string, path: string, folder?: string): Promise<Response> {
  const headers: Record<string, string> = { [LAUNCH_TOKEN_HEADER]: TOKEN };
  if (folder !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return fetch(`${base}${path}`, {
    method: folder === undefined ? 'GET' : 'POST',
    headers,
    body: folder === undefined ? undefined : JSON.stringify({ folder }),
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
  });
}

async function expectAnswer(answer: Response, status: number, body: unknown): Promise<void> {
  expect(answer.status).toBe(status);
  expect(await answer.json()).toEqual(body);
}

function suggestedOf(folders: Folders): string {
  return join(folders.programFolder, 'data');
}

describe('the data folder in the backend entry', { timeout: TEST_LIMIT_MS }, () => {
  afterEach(stopEntries);
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  });

  test('on a fresh service folder asks for a folder and keeps the database routes closed', async () => {
    const folders = await entryFolders();
    const suggested = suggestedOf(folders);
    const base = await startEntryWithin(folders);
    const needed = { state: 'needed', suggested, earlier: null };
    await expectAnswer(await ask(base, LOCATION_PATH), 200, needed);
    await expectAnswer(await ask(base, '/api/health'), 200, { status: 'ok' });
    const choices = await ask(base, '/api/model-choices');
    await expectAnswer(choices, 409, { error: { code: LOCATION_NEEDED, suggested } });
  });

  // The record is written before the spawn and read once at the entry's start, so the two
  // processes leave no order open.
  test('tells that the recorded folder is missing', async () => {
    const folders = await entryFolders();
    const missing = join(dirname(folders.programFolder), 'gone');
    await recordChoice(folders.serviceFolder, missing);
    const base = await startEntryWithin(folders);
    const earlier = { problem: 'folder_missing', folder: missing };
    const needed = { state: 'needed', suggested: suggestedOf(folders), earlier };
    await expectAnswer(await ask(base, LOCATION_PATH), 200, needed);
  });

  test('refuses the program folder, its runtime, a path too long and broken Unicode, and keeps nothing', async () => {
    const folders = await entryFolders();
    const runtime = join(folders.programFolder, RUNTIME_FOLDER);
    await mkdir(runtime);
    const root = dirname(folders.programFolder);
    const tooLong = join(root, 'x'.repeat(MAX_DATA_FOLDER_LENGTH - root.length));
    expect(tooLong).toHaveLength(MAX_DATA_FOLDER_LENGTH + 1);
    // A lone high unit, which the request's JSON carries as an escape: Node would make the folder
    // under another name.
    const notWellFormed = `${join(root, 'chosen')}${String.fromCharCode(0xd800)}x`;
    const base = await startEntryWithin(folders);
    const listed = await readdir(root);

    const programRefusal = { error: { code: 'location.program_folder' } };
    await expectAnswer(await ask(base, LOCATION_PATH, folders.programFolder), 422, programRefusal);
    await expectAnswer(await ask(base, LOCATION_PATH, runtime), 422, programRefusal);
    const tooLongRefusal = { error: { code: 'location.too_long', limit: MAX_DATA_FOLDER_LENGTH } };
    await expectAnswer(await ask(base, LOCATION_PATH, tooLong), 422, tooLongRefusal);
    const badNameRefusal = { error: { code: 'location.bad_name' } };
    await expectAnswer(await ask(base, LOCATION_PATH, notWellFormed), 422, badNameRefusal);

    const needed = { state: 'needed', suggested: suggestedOf(folders), earlier: null };
    await expectAnswer(await ask(base, LOCATION_PATH), 200, needed);
    expect(await readRecord(folders.serviceFolder)).toEqual({ kind: 'none' });
    expect(await readdir(root)).toEqual(listed);
  });
});
