import { resolve } from 'node:path';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { FolderProblem } from '@mythori/machine/src/data-folder/index.ts';
import {
  DATABASE_FAILED,
  DATABASE_OPENING,
  FOLDER_REFUSALS,
  LOCATION_NEEDED,
  LOCATION_NOT_ASKED,
  LOCATION_NOT_RECORDED,
  LOCATION_PATH,
  locationAnswer,
} from '@mythori/shared/contract/location.ts';
import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
} from '@mythori/shared/contract/machine-link.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import type { AppBacking, ChooseOutcome } from '../../src/location/types/location.ts';
import { LOOPBACK_HOST, listenLoopback } from '../../src/system/listen.ts';
import type { ListeningServer, LocalAddress } from '../../src/types/launch.ts';
import { fakeData, readyBacking } from './fake-data.ts';

const TOKEN = 'b'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const JSON_TYPE = { 'content-type': 'application/json' };

const SUGGESTED = resolve('program', 'data');
const FOLDER = resolve('chosen');

const NEEDED: LocationAnswer = { state: 'needed', suggested: SUGGESTED, earlier: null };
const OPENING: LocationAnswer = { state: 'opening', folder: FOLDER };
const READY: LocationAnswer = { state: 'ready', folder: FOLDER };
const FAILED: LocationAnswer = { state: 'failed', folder: FOLDER, reason: 'the server ended' };
const STATES = [NEEDED, OPENING, READY, FAILED];

// A path no group of routes holds, and one the test adds after the app is built.
const UNKNOWN_PATH = '/api/none';
const ADDED_PATH = '/api/added';
// A path of a group buildApp attaches, which needs the database.
const CHOICES_PATH = '/api/model-choices';

// Sent in a rejected body: an answer that holds it repeats what was sent.
const MARKER = 'folder-marker-7c1e';

// A request on the real port that never gets its answer would hold the test until vitest's own
// timeout, with no word on why.
const ANSWER_LIMIT_MS = 5_000;
// The longest test gives each refusal a code of the shared list: it asks once for each refusal,
// one request after another. One more limit is left for the rest of the test.
const TEST_LIMIT_MS = (FOLDER_REFUSALS.length + 1) * ANSWER_LIMIT_MS;

const GATE_ROWS = [
  {
    state: NEEDED,
    status: 409,
    body: { error: { code: LOCATION_NEEDED, suggested: SUGGESTED } },
  },
  { state: OPENING, status: 503, body: { error: { code: DATABASE_OPENING } } },
  { state: FAILED, status: 503, body: { error: { code: DATABASE_FAILED } } },
];

// In the order of the shared list of refusal codes, each with the detail its answer carries.
const PROBLEMS: FolderProblem[] = [
  { code: 'not_absolute' },
  { code: 'bad_name' },
  { code: 'too_long', limit: 180 },
  { code: 'program_folder' },
  { code: 'service_folder' },
  { code: 'not_a_folder' },
  { code: 'not_writable', cause: 'EPERM' },
  { code: 'not_checked', cause: 'no answer within 20 s' },
];

interface Asked {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

const fake = fakeData(NEEDED);
const records: string[] = [];
const write: JournalWrite = (text) => {
  records.push(text);
};
let server: ListeningServer;
let base: string;

/** Asks the app with the token; the row's own headers come on top. */
function ask(path: string, asked: Asked = {}): Promise<Response> {
  const { method = 'GET', headers = {}, body } = asked;
  return fetch(`${base}${path}`, {
    method,
    body,
    headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, ...headers },
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
  });
}

function postChoice(body: string, headers: Record<string, string> = JSON_TYPE): Promise<Response> {
  return ask(LOCATION_PATH, { method: 'POST', headers, body });
}

function askHello(): Promise<Response> {
  const hello = { programVersion: '0.0.0', system: 'windows-x64', contract: MACHINE_CONTRACT };
  return ask(MACHINE_HELLO_PATH, {
    method: 'POST',
    headers: JSON_TYPE,
    body: JSON.stringify(hello),
  });
}

/** Opens the machine's event stream, reads its first piece and lets it go. */
async function openEvents(): Promise<{ status: number; type: string | null; first: string }> {
  const controller = new AbortController();
  const answer = await fetch(`${base}${MACHINE_EVENTS_PATH}`, {
    headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ANSWER_LIMIT_MS)]),
  });
  const reader = answer.body?.getReader();
  const piece = await reader?.read();
  await reader?.cancel();
  controller.abort();
  const first = piece?.value === undefined ? '' : new TextDecoder().decode(piece.value);
  return { status: answer.status, type: answer.headers.get('content-type'), first };
}

beforeAll(async () => {
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
  const backing: AppBacking = { ...readyBacking(), data: fake };
  // The added route stands for routes a later part attaches to the built app.
  const app = buildApp(local, backing, write).get(ADDED_PATH, () => ({ status: 'ok' }));
  server = await listenLoopback(app, escapedErrorAnswer(local, write));
  local.port = server.port;
  base = `http://${LOOPBACK_HOST}:${server.port}`;
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  fake.show(NEEDED);
  fake.answerChoice({ kind: 'not_asked' });
  fake.chosen.length = 0;
  records.length = 0;
});

describe('the gate', { timeout: TEST_LIMIT_MS }, () => {
  test.each(GATE_ROWS)('in state $state.state answers $status with its code', async (row) => {
    fake.show(row.state);
    const answer = await ask(CHOICES_PATH);
    expect(answer.status).toBe(row.status);
    expect(await answer.json()).toEqual(row.body);
  });

  test.each(['GET', 'POST', 'PUT', 'DELETE', 'HEAD'])('answers a %s with 409', async (method) => {
    const answer = await ask(CHOICES_PATH, { method });
    expect(answer.status).toBe(409);
  });

  test('answers a body that fails its schema with 409, not 422', async () => {
    const answer = await ask('/api/model-services', {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({ name: 5 }),
    });
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({ error: { code: LOCATION_NEEDED } });
  });

  test("leaves a preflight to the guard's answer", async () => {
    const answer = await fetch(`${base}${CHOICES_PATH}`, {
      method: 'OPTIONS',
      headers: { origin: WINDOW_ORIGIN, 'access-control-request-method': 'GET' },
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    expect(answer.status).toBe(204);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
  });

  test("leaves a request without the token to the guard's refusal", async () => {
    const answer = await fetch(`${base}${CHOICES_PATH}`, {
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });

  test("gives its refusal the window's headers", async () => {
    const answer = await ask(CHOICES_PATH, { headers: { origin: WINDOW_ORIGIN } });
    expect(answer.status).toBe(409);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
  });

  test('refuses an unknown path until the database is ready', async () => {
    expect((await ask(UNKNOWN_PATH)).status).toBe(409);
    fake.show(READY);
    expect((await ask(UNKNOWN_PATH)).status).toBe(404);
  });

  test('covers a route added after the app is built', async () => {
    expect((await ask(ADDED_PATH)).status).toBe(409);
    fake.show(READY);
    expect((await ask(ADDED_PATH)).status).toBe(200);
  });

  test('reads the path without its query', async () => {
    expect((await ask(`${CHOICES_PATH}?x=1`)).status).toBe(409);
    expect((await ask('/api/health?x=1')).status).toBe(200);
  });

  test.each([
    '/API/HEALTH',
    '/api/health/',
    '//api/health',
    '/api/%68ealth',
    '/api/health;x',
    `${LOCATION_PATH}/x`,
  ])('refuses %s, which is no open path as written', async (path) => {
    expect((await ask(path)).status).toBe(409);
  });

  test.each(STATES)('lets the open paths by in state $state', async (state) => {
    fake.show(state);
    expect((await ask('/api/health')).status).toBe(200);
    expect((await ask(LOCATION_PATH)).status).toBe(200);
    const hello = await askHello();
    expect(hello.status).toBe(200);
    expect(await hello.json()).toEqual({ compatible: true });
    const events = await openEvents();
    expect(events).toMatchObject({ status: 200, type: 'text/event-stream' });
    expect(events.first).toContain('event: ping');
  });

  test('a ready state with no database answers 500 and journals why', async () => {
    fake.show(READY);
    const answer = await ask(CHOICES_PATH);
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ error: { code: 'server.unexpected' } });
    expect(records.join('')).toContain('the database is not open');
  });
});

describe(`GET ${LOCATION_PATH}`, { timeout: TEST_LIMIT_MS }, () => {
  const answers: LocationAnswer[] = [
    ...STATES,
    { ...NEEDED, earlier: { problem: 'folder_missing', folder: FOLDER } },
    { ...NEEDED, earlier: { problem: 'record_unreadable', reason: 'not JSON' } },
  ];

  test.each(answers)('answers state $state with what the holder shows', async (shown) => {
    fake.show(shown);
    const answer = await ask(LOCATION_PATH);
    expect(answer.status).toBe(200);
    expect(locationAnswer.parse(await answer.json())).toEqual(shown);
  });
});

describe(`POST ${LOCATION_PATH}`, { timeout: TEST_LIMIT_MS }, () => {
  const choice = JSON.stringify({ folder: FOLDER });

  test.each([
    {
      outcome: { kind: 'opening', folder: FOLDER } as ChooseOutcome,
      status: 200,
      body: { state: 'opening', folder: FOLDER },
    },
    {
      outcome: { kind: 'not_asked' } as ChooseOutcome,
      status: 409,
      body: { error: { code: LOCATION_NOT_ASKED } },
    },
    {
      outcome: { kind: 'not_recorded', cause: 'EACCES' } as ChooseOutcome,
      status: 500,
      body: { error: { code: LOCATION_NOT_RECORDED, cause: 'EACCES' } },
    },
  ])('answers the outcome $outcome.kind with $status', async (row) => {
    fake.answerChoice(row.outcome);
    const answer = await postChoice(choice);
    expect(answer.status).toBe(row.status);
    expect(await answer.json()).toEqual(row.body);
  });

  test.each(PROBLEMS)('answers a refusal for $code with 422 and its detail', async (problem) => {
    fake.answerChoice({ kind: 'refused', problem });
    const answer = await postChoice(choice);
    expect(answer.status).toBe(422);
    const { code, ...detail } = problem;
    expect(await answer.json()).toEqual({ error: { code: `location.${code}`, ...detail } });
  });

  test('gives each refusal a code of the shared list, and the list holds no other', async () => {
    const codes: unknown[] = [];
    for (const problem of PROBLEMS) {
      fake.answerChoice({ kind: 'refused', problem });
      const body = (await (await postChoice(choice)).json()) as { error: { code: unknown } };
      codes.push(body.error.code);
    }
    expect(codes).toEqual([...FOLDER_REFUSALS]);
  });

  test('passes the folder to the holder as it was sent, white space at its ends included', async () => {
    const sent = `  ${FOLDER}　 `;
    fake.answerChoice({ kind: 'opening', folder: FOLDER });
    const answer = await postChoice(JSON.stringify({ folder: sent }));
    expect(answer.status).toBe(200);
    expect(fake.chosen).toEqual([sent]);
  });

  test.each([
    { name: 'a text that is not JSON', body: MARKER, headers: { 'content-type': 'text/plain' } },
    { name: 'a body that is not an object', body: JSON.stringify(MARKER), headers: JSON_TYPE },
    { name: 'no folder', body: JSON.stringify({ place: MARKER }), headers: JSON_TYPE },
    { name: 'a number for the folder', body: JSON.stringify({ folder: 5 }), headers: JSON_TYPE },
    { name: 'an empty folder', body: JSON.stringify({ folder: '' }), headers: JSON_TYPE },
    {
      name: 'a folder of 1,001 characters',
      body: JSON.stringify({ folder: MARKER.padEnd(1001, 'x') }),
      headers: JSON_TYPE,
    },
  ])('refuses $name as invalid, without repeating it', async (row) => {
    fake.answerChoice({ kind: 'opening', folder: FOLDER });
    const answer = await postChoice(row.body, row.headers);
    const text = await answer.text();
    expect(answer.status).toBe(422);
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'request.invalid', on: 'body' } });
    expect(text).not.toContain(MARKER);
    expect(fake.chosen).toEqual([]);
  });

  // Elysia answers a body it cannot read as JSON itself, before any schema.
  test('refuses a JSON body that does not parse with 400, without repeating it', async () => {
    fake.answerChoice({ kind: 'opening', folder: FOLDER });
    const answer = await postChoice(`{"folder":"${MARKER}"`);
    expect(answer.status).toBe(400);
    expect(await answer.text()).not.toContain(MARKER);
    expect(fake.chosen).toEqual([]);
  });
});
