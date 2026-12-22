import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openLocalDatabase, SERVER_PATIENCE_MS } from '@mythori/data/database/index.ts';
import { removeOldEvents } from '@mythori/data/events/index.ts';
import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import { startLoop } from '@mythori/data/queue/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import {
  checkDataFolder,
  lookAtFolder,
  RUNTIME_FOLDER,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import {
  LOCATION_NEEDED,
  LOCATION_PATH,
  locationAnswer,
} from '@mythori/shared/contract/location.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { afterAll, expect, test } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import { startLocalData } from '../../src/location/tools/local-data.ts';
import type { LocalData } from '../../src/location/types/location.ts';
import { LOOPBACK_HOST, listenLoopback } from '../../src/system/listen.ts';
import { dataOpener } from '../../src/tools/open-data/open-data.ts';
import type { ListeningServer, LocalAddress } from '../../src/types/launch.ts';

const TOKEN = 'f'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const MASTER_KEY = '5'.repeat(64);

// Letters of three scripts and a space: the database must work under a program folder whose path
// the PostgreSQL programs can only read as UTF-8.
const PROGRAM_NAME = 'программа αβγ 字';
const CHOICES_PATH = '/api/model-choices';
const POSTMASTER_FILE = 'postmaster.pid';
const POLL_MS = 100;

// Between the choice and the ready state run the folder check, the record's write, initdb, the
// server's start, the migrations and the first account, none of which the test controls: the
// wait for it is as long as the database's own code waits for a start or a stop.
const OPENING_LIMIT_MS = SERVER_PATIENCE_MS;
// A request on the loopback address; a choice waits inside the holder 20 s for its check and 5 s
// for its record at most.
const REQUEST_LIMIT_MS = 30_000;
const REQUESTS_AFTER_OPENING = 4;
const MARGIN_MS = 60_000;
// Two openings and two closes, each ending by the database's own limits, and the requests between
// them, so that a named deadline ends a wait before the test's timeout can.
const TEST_TIMEOUT_MS =
  4 * SERVER_PATIENCE_MS + REQUESTS_AFTER_OPENING * REQUEST_LIMIT_MS + MARGIN_MS;
// Each holder still open may be opening and then closing.
const CLEANUP_TIMEOUT_MS = 4 * SERVER_PATIENCE_MS + MARGIN_MS;

interface Places {
  programFolder: string;
  serviceFolder: string;
}

interface Backed {
  data: LocalData;
  base: string;
}

const holders: LocalData[] = [];
const servers: ListeningServer[] = [];
const journal: string[] = [];
const write: JournalWrite = (text) => {
  journal.push(text);
};
// The test's own temporary folder, noted as soon as it is made.
let root: string | null = null;

// In place before the first folder is made, so a failure anywhere still closes every holder and
// stops the servers they started.
afterAll(async () => {
  const closings = [...servers, ...holders].map((each) => each.close());
  const ends = await Promise.allSettled(closings);
  if (root !== null) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  for (const end of ends) {
    if (end.status === 'rejected') {
      throw end.reason;
    }
  }
}, CLEANUP_TIMEOUT_MS);

async function makePlaces(): Promise<Places> {
  root = await mkdtemp(join(tmpdir(), 'mythori-choice-'));
  const programFolder = join(root, PROGRAM_NAME);
  const serviceFolder = join(root, 'service');
  await mkdir(join(programFolder, RUNTIME_FOLDER), { recursive: true });
  await mkdir(serviceFolder);
  return { programFolder, serviceFolder };
}

/** A real holder over the places and the app on a loopback port in front of it. */
async function startBacked(places: Places): Promise<Backed> {
  const data = await startLocalData({
    ...places,
    journal: write,
    open: dataOpener({
      open: openLocalDatabase,
      removeOldEvents,
      startLoop,
      kinds: [],
      limits: async () => ({}),
      waiting: async () => [],
      journal: write,
    }),
    folders: { readRecord, lookAtFolder, checkDataFolder, recordChoice },
  });
  holders.push(data);
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
  const backing = { data, masterKey: masterKeyFromText(MASTER_KEY) };
  const server = await listenLoopback(
    buildApp(local, backing, write),
    escapedErrorAnswer(local, write),
  );
  servers.push(server);
  local.port = server.port;
  return { data, base: `http://${LOOPBACK_HOST}:${server.port}` };
}

function ask(base: string, path: string, body?: string): Promise<Response> {
  const headers: Record<string, string> = { [LAUNCH_TOKEN_HEADER]: TOKEN };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
  });
}

async function readLocation(base: string): Promise<LocationAnswer> {
  const answer = await ask(base, LOCATION_PATH);
  return locationAnswer.parse(await answer.json());
}

/**
 * Asks where the data folder stands until it no longer opens; fails with the last answer and
 * what the holder and PostgreSQL wrote to the journal.
 */
async function untilOpened(base: string): Promise<LocationAnswer> {
  const deadline = Date.now() + OPENING_LIMIT_MS;
  for (;;) {
    const answer = await readLocation(base);
    if (answer.state !== 'opening') {
      return answer;
    }
    if (Date.now() >= deadline) {
      const last = JSON.stringify(answer);
      throw new Error(
        `the database still opens after ${OPENING_LIMIT_MS} ms; last answer: ${last}; journal:\n${journal.join('')}`,
      );
    }
    await delay(POLL_MS);
  }
}

/** A route that reads the database answers from it. */
async function expectFiveChoices(base: string): Promise<void> {
  const answer = await ask(base, CHOICES_PATH);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toHaveLength(5);
}

// Wherever the database keeps its cluster inside the data folder. A listing that fails fails the
// test: a folder that could not be read is no evidence that no server runs.
async function postmasterFiles(dataFolder: string): Promise<string[]> {
  const entries = await readdir(dataFolder, { recursive: true });
  return entries.filter((entry) => basename(entry) === POSTMASTER_FILE);
}

test('a chosen folder brings the database up without a restart, and the next start opens it unasked', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const places = await makePlaces();
  const suggested = join(places.programFolder, 'data');
  const first = await startBacked(places);

  const refused = await ask(first.base, CHOICES_PATH);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: { code: LOCATION_NEEDED, suggested } });

  const chosen = await ask(first.base, LOCATION_PATH, JSON.stringify({ folder: suggested }));
  expect(chosen.status).toBe(200);
  expect(await chosen.json()).toEqual({ state: 'opening', folder: suggested });

  expect(await untilOpened(first.base)).toEqual({ state: 'ready', folder: suggested });
  await expectFiveChoices(first.base);
  expect(await readRecord(places.serviceFolder)).toEqual({ kind: 'named', folder: suggested });
  expect(await postmasterFiles(suggested)).toHaveLength(1);

  await first.data.close();
  expect(await postmasterFiles(suggested)).toEqual([]);

  const second = await startBacked(places);
  expect(await untilOpened(second.base)).toEqual({ state: 'ready', folder: suggested });
  await expectFiveChoices(second.base);

  await second.data.close();
  expect(await postmasterFiles(suggested)).toEqual([]);
});
