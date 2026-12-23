import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SERVER_PATIENCE_MS } from '@mythori/data/database/index.ts';
import { locationAnswer } from '@mythori/shared/contract/location.ts';
import { MACHINE_CONTRACT, MACHINE_PING_EVENT } from '@mythori/shared/contract/machine-link.ts';
import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type {
  ModelService,
  ServiceCheckFailure,
  ServiceKind,
} from '@mythori/shared/types/model-services.ts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { askProject, askTranslation } from './ask-project.ts';
import { callingJob } from './calling-job.ts';
import { startEchoService } from './echo-service.ts';
import {
  captureOutput,
  closeTraces,
  createTraces,
  FENCE,
  openDataOf,
  ROOT_NAME,
  startRealProgram,
  TOKEN,
} from './real-program.ts';
import {
  EXPECTED_FACTS,
  factsOf,
  HOLD_LIMIT_MS,
  JOB_END_LIMIT_MS,
  workJob,
} from './run-journey.ts';
import {
  CIPHER_FORM,
  jsonOf,
  keysIn,
  nameOfKey,
  piecesOfKey,
  readEveryRow,
  searchFiles,
  shown,
} from './scans.ts';
import type { EchoMode, EchoService } from './types/echo-service.ts';
import type { SceneTraces } from './types/project-journey.ts';
import type { OutputCapture, RealProgram } from './types/real-program.ts';
import type { Asked, SendOptions } from './types/requests.ts';
import type { CallingJob, RunTraces } from './types/run-journey.ts';
import type { FilesRead, RowsRead } from './types/scans.ts';

// The whole backend is taken through one journey with made-up service keys, against a service
// that writes every key back. The tests after it look for a piece of a key in everything the
// journey left: the answers, the journal, the output, the rows and the files of the database.
// A part the entry starts that has no route is in this journey only when its author starts it in
// real-program.ts; the queue's loop is started there, with the program's own kinds of job and the
// one of calling-job.ts. No route makes a model call itself; the jobs of two runs make them. In the
// first the echo service refuses as a service that fails, so the job's role waits, then as a model
// that will not answer, so the job fails for good. In the second it refuses so the translation of a
// scene, which a route asks for. What that leaves is searched: the rows of the calls, the role's
// hold, the job's reason, the run's report, the events and the loop's line in the journal.
// Not covered: other kinds of service and other forms of an answer (the data package tests the
// cleaning of a failure's words), words a kind writes itself instead of those it was handed, and
// the answers to a pause, a resume and a stop of the run: the journey asks only the start.

// A request on the loopback address; a check of a service has a limit of 20 s of its own.
const REQUEST_LIMIT_MS = 30_000;
const REQUESTS_AND_SEARCH_MS = 180_000;
const MARGIN_MS = 60_000;
// One opening of the database and one closing, each ending by the database's own limits. The close
// first waits for the loop's stop, 20 s at most, inside the margin.
const JOURNEY_LIMIT_MS =
  2 * SERVER_PATIENCE_MS +
  REQUESTS_AND_SEARCH_MS +
  HOLD_LIMIT_MS +
  2 * JOB_END_LIMIT_MS +
  MARGIN_MS;
const CLEANUP_TIMEOUT_MS = 2 * SERVER_PATIENCE_MS + MARGIN_MS;
const POLL_MS = 100;

// Made up, never real ones. No two share 8 characters, so a piece tells whose key it is. No piece
// is all hexadecimal digits, so a row's random id cannot repeat one, and none holds the fence of
// the folder's name. A failure gives a key's name from here, never a piece of a key and never a
// body, which may hold one: a text of the program is compared and told only through shown().
const KEYS = {
  plain: 'sk-plain-Hq7Zt2Wm9Xv4Kp6Lr8Nj',
  // Holds characters that JSON or an address writes otherwise.
  awkward: String.raw`mk/9+pr~f="q\<&>7f!3e(8d)1*c5'b2a`,
  changed: 'gk-Ty3Uw8Jn5Bz1Mh6Qs0Vd4Rg7',
  lineFeed: 'Qm4xT8vLz2Wc6Rk0\nHn5sPj9eYb3Gd7Uf',
  spaced: 'Xa1rKw6oMq8iBt4y Zl7uVe2hCs9pFg5n',
  nameless: 'nl-Pc9Xk2Lf7Wt4Zr1Hy8Gm5Jq3',
  broken: 'bk-Vn6Jz3Rw9Hq1Xt5Ks8Lp2Ym4',
  patchRefused: 'pr-Gw4Mt7Yk2Zs9Qh5Jx1Rn8Lv6',
  late: 'lt-Kz8Hr5Vq2Jw7Ym3Xp9Gt1Ns4',
};
const PIECES = Object.values(KEYS).flatMap(piecesOfKey);

const KEY_OF_KIND: Record<ServiceKind, string> = {
  openai: KEYS.plain,
  google: KEYS.plain,
  openrouter: KEYS.plain,
  'openai-compatible': KEYS.awkward,
  anthropic: KEYS.awkward,
};

const ERROR_MARK = 'capture-mark-error';
const CAUSE_MARK = 'capture-mark-cause';
const BYTES_MARK = 'capture-mark-bytes';

const SERVICES = '/api/model-services';
const SERVICE = '/api/model-services/:id';
const CHECK = '/api/model-services/:id/check';
const PROBE_PATH = '/probe';
const LANDING_PATH = '/landed';
const MODEL_ID = 'model-a';
const HELLO = { programVersion: '0.0.0', system: 'windows-x64', contract: MACHINE_CONTRACT };
const UNKNOWN_SERVICE = '00000000-0000-4000-8000-000000000000';

const UNASKED_ROUTE_MESSAGE =
  'The backend has a route that this journey does not ask in its counted part: after every ' +
  'service with a key has failed its checks with the key written back, and before the ' +
  "services' table is taken away. A request sent earlier or later does not count: its answer " +
  'could not hold what a leak would show. Add a request for the route to askWithKeys() in this ' +
  'file, or beside it in journey() before failAndReadRows(), through send() with the route ' +
  'spelled as buildApp spells it; its answer is then searched for the keys with the rest. A ' +
  'route that streams is asked with stream: true, and must send by itself a first event that ' +
  'ends in a blank line, or the request ends at its limit. When that first event holds no data, ' +
  'as a ping does, read on with until, the text of an event that does, and with lastEventId for ' +
  'a replay of the stored events. A route that can make a model call must make one through the ' +
  "echo service in its fail mode, so that the service's words reach whatever that route stores.";

interface Checked {
  kind: ServiceKind;
  mode: EchoMode;
  /** The word the service's card gives, as shown() lets it out. */
  word: string | null;
}

const traces = createTraces();
// In place before anything is made, so a failure anywhere still stops the server and removes
// the folder.
afterAll(() => closeTraces(traces), CLEANUP_TIMEOUT_MS);

const answers: Asked[] = [];
let sent = 0;
const checked: Checked[] = [];
let capture: OutputCapture;
let echo: EchoService;
let other: EchoService;
let program: RealProgram;
let job: CallingJob;
let run: RunTraces;
let translation: SceneTraces;
let rows: RowsRead;
let files: FilesRead;
let storedCipher: string;
// The counted part of the answers, by their places in the list: from after every service with a
// key has failed its checks, the key written back, to before the services' table is taken away.
let countedFrom: number | null = null;
let countedUntil: number | null = null;

/** Sends a request with the launch token and keeps its answer. */
async function send(method: string, route: string, options: SendOptions = {}): Promise<Asked> {
  sent += 1;
  try {
    const asked = { method, route, ...(await answerTo(method, route, options)) };
    answers.push(asked);
    return asked;
  } catch (error) {
    // A request cut off at its limit names neither itself nor the step it was sent from.
    throw new Error(`${method} ${route} gave no whole answer: ${String(error)}`, { cause: error });
  }
}

async function answerTo(
  method: string,
  route: string,
  options: SendOptions,
): Promise<Pick<Asked, 'status' | 'text' | 'body'>> {
  const { params = {}, query = '', body } = options;
  const { type = 'application/json', stream = false } = options;
  const { until = '', lastEventId, limitMs = REQUEST_LIMIT_MS } = options;
  const headers: Record<string, string> = { [LAUNCH_TOKEN_HEADER]: TOKEN };
  if (body !== undefined) {
    headers['content-type'] = type;
  }
  if (lastEventId !== undefined) {
    headers['last-event-id'] = lastEventId;
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(limitMs)]);
  const address = `${program.base}${filled(route, params)}${query}`;
  const answer = await fetch(address, { method, headers, body, signal });
  const read = stream ? await eventsUntil(answer, until) : await answer.text();
  controller.abort();
  const head = [...answer.headers].map(([name, value]) => `${name}: ${value}`);
  const text = [`${answer.status} ${answer.statusText}`, ...head, '', read].join('\n');
  return { status: answer.status, text, body: read };
}

function filled(route: string, params: Record<string, string>): string {
  let path = route;
  for (const [name, value] of Object.entries(params)) {
    path = path.replace(`:${name}`, encodeURIComponent(value));
  }
  return path;
}

/**
 * The answer's body up to the blank line that ends the first event with the text, any event for an
 * empty one. Throws when the body ends or the request's limit passes before it.
 */
async function eventsUntil(answer: Response, wanted: string): Promise<string> {
  const reader = answer.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const hasCome = (): boolean => {
    const start = text.indexOf(wanted);
    return start !== -1 && text.includes('\n\n', start);
  };
  try {
    while (!hasCome()) {
      const piece = await reader?.read();
      if (piece?.value === undefined) {
        throw new Error('the stream ended');
      }
      text += decoder.decode(piece.value, { stream: true });
    }
  } catch (error) {
    const what = wanted === '' ? 'its first event' : `an event with "${wanted}"`;
    const names = [...text.matchAll(/^event: (.*)$/gm)].map(([, name = '']) => shown(name, KEYS));
    const came = `it sent ${text.length} characters, with the events: ${names.join(', ')}`;
    throw new Error(`${what} did not come: ${String(error)}; ${came}`, { cause: error });
  }
  await reader?.cancel();
  return text;
}

/** Sends and holds the answer to its status: a journey that goes another way fails where it left. */
async function ask(
  status: number,
  method: string,
  route: string,
  options?: SendOptions,
): Promise<Asked> {
  const asked = await send(method, route, options);
  const answered = `answered ${asked.status} with ${asked.body.length} characters`;
  expect(asked.status, `${method} ${route} ${answered}`).toBe(status);
  return asked;
}

function askJson(
  status: number,
  method: string,
  route: string,
  options: { params?: Record<string, string>; json: unknown },
): Promise<Asked> {
  return ask(status, method, route, { params: options.params, body: JSON.stringify(options.json) });
}

function writeMarks(): void {
  console.error(new Error(ERROR_MARK, { cause: new Error(CAUSE_MARK) }));
  process.stderr.write(Buffer.from(`${BYTES_MARK}\n`));
}

async function askWithoutServices(): Promise<void> {
  await ask(200, 'GET', '/api/health');
  await ask(200, 'GET', '/api/location');
  await chooseFolder(200);
  await untilReady();
  await askJson(200, 'POST', '/machine/hello', { json: HELLO });
}

function chooseFolder(status: number): Promise<Asked> {
  const json = { folder: join(program.root, 'data') };
  return askJson(status, 'POST', '/api/location', { json });
}

async function untilReady(): Promise<void> {
  const deadline = Date.now() + SERVER_PATIENCE_MS;
  for (;;) {
    const { route, body } = await ask(200, 'GET', '/api/location');
    const { state } = locationAnswer.parse(jsonOf(body, route));
    if (state === 'ready') {
      return;
    }
    if (state !== 'opening') {
      throw new Error(`the database did not open: its state is ${state}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`the database still opens after ${SERVER_PATIENCE_MS} ms`);
    }
    await delay(POLL_MS);
  }
}

/** Adds a service of every kind at the echo service; gives their ids. */
async function addServices(): Promise<Record<ServiceKind, string>> {
  const ids: Partial<Record<ServiceKind, string>> = {};
  for (const kind of serviceKind.options) {
    const json = { name: kind, kind, baseUrl: echo.baseUrl, apiKey: KEY_OF_KIND[kind] };
    ids[kind] = cardOf(await askJson(200, 'POST', SERVICES, { json })).id;
  }
  return ids as Record<ServiceKind, string>;
}

function cardOf(asked: Asked): ModelService {
  return jsonOf(asked.body, asked.route) as ModelService;
}

async function askRefusedAdditions(): Promise<void> {
  const service = { name: 'refused', kind: 'openai', baseUrl: null };
  await askJson(422, 'POST', SERVICES, { json: { ...service, apiKey: KEYS.lineFeed } });
  await askJson(422, 'POST', SERVICES, { json: { ...service, apiKey: KEYS.spaced } });
  const nameless = { kind: 'openai', baseUrl: null, apiKey: KEYS.nameless };
  await askJson(422, 'POST', SERVICES, { json: nameless });
  const start = '{"name":"a","kind":"openai","baseUrl":null,"apiKey":';
  const cut = `${start}"${KEYS.broken}`;
  await ask(400, 'POST', SERVICES, { body: cut });
  await ask(422, 'POST', SERVICES, { body: cut, type: 'text/plain' });
  await ask(400, 'POST', SERVICES, { body: `${start}${KEYS.broken}}` });
}

async function changeKey(google: string): Promise<void> {
  const json = { baseUrl: echo.baseUrl, apiKey: KEYS.changed };
  await askJson(200, 'PATCH', SERVICE, { params: { id: google }, json });
}

/**
 * How a check ends in each mode of the echo service, in the order the journey sets them: the
 * refusals that write the key back come last, so the rows are read as such a refusal left them.
 */
function checkRows(): { mode: EchoMode; word: ServiceCheckFailure }[] {
  return [
    { mode: { kind: 'hang-up' }, word: 'unreachable' },
    { mode: { kind: 'redirect', to: `${other.baseUrl}${LANDING_PATH}` }, word: 'redirected' },
    { mode: { kind: 'fail', status: 401 }, word: 'key_rejected' },
    { mode: { kind: 'fail', status: 400 }, word: 'bad_response' },
  ];
}

async function failChecks(ids: Record<ServiceKind, string>): Promise<void> {
  for (const kind of serviceKind.options) {
    for (const { mode } of checkRows()) {
      echo.mode = mode;
      const card = cardOf(await ask(200, 'POST', CHECK, { params: { id: ids[kind] } }));
      checked.push({ kind, mode, word: shown(card.statusDetail, KEYS) });
    }
  }
}

/** Asks, now that every service with a key has failed, the routes no other step asks after it. */
async function askWithKeys(ids: Record<ServiceKind, string>): Promise<void> {
  await ask(200, 'GET', '/api/health');
  await ask(200, 'GET', '/api/location');
  await chooseFolder(409);
  await askJson(200, 'POST', '/machine/hello', { json: HELLO });
  await ask(200, 'GET', SERVICES);
  await askRefusedAdditions();
  await askJson(200, 'PATCH', SERVICE, { params: { id: ids.openai }, json: { name: 'renamed' } });
  const refused = { apiKey: KEYS.patchRefused };
  await askJson(422, 'PATCH', SERVICE, { params: { id: ids.google }, json: refused });
}

async function passCheck(ids: Record<ServiceKind, string>): Promise<void> {
  echo.mode = { kind: 'models' };
  const params = { id: ids['openai-compatible'] };
  const { status } = cardOf(await ask(200, 'POST', CHECK, { params }));
  expect(shown(status, KEYS)).toBe('ok');
}

/** A request without a key follows the redirect: the other service would have got a followed key. */
async function probeRedirect(): Promise<void> {
  echo.mode = { kind: 'redirect', to: `${other.baseUrl}${LANDING_PATH}` };
  const answer = await fetch(`${echo.baseUrl}${PROBE_PATH}`, {
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
  });
  await answer.arrayBuffer();
}

async function chooseAndRemove(ids: Record<ServiceKind, string>): Promise<void> {
  const chosen = ids['openai-compatible'];
  await ask(200, 'GET', '/api/model-services/:id/models', { params: { id: chosen } });
  const choice = '/api/model-choices/:field';
  const params = { field: 'middle' };
  const json = { serviceId: chosen, modelId: MODEL_ID, params: {} };
  await askJson(200, 'PUT', choice, { params, json });
  await ask(200, 'GET', '/api/model-choices');
  await askJson(422, 'PUT', choice, { params, json: { ...json, serviceId: UNKNOWN_SERVICE } });
  await ask(409, 'DELETE', SERVICE, { params: { id: chosen } });
  await ask(200, 'DELETE', SERVICE, { params: { id: ids.openai } });
}

/** Takes the services' table away, so that a stored key travels in a query that fails. */
async function failAndReadRows(): Promise<void> {
  const { db } = openDataOf(program);
  await db.execute(sql`alter table model_services rename to model_services_gone`);
  const late = { name: 'late', kind: 'openai', baseUrl: null, apiKey: KEYS.late };
  await askJson(500, 'POST', SERVICES, { json: late });
  await ask(500, 'GET', SERVICES);
  rows = await readEveryRow(db);
}

async function stopAndReadFiles(): Promise<void> {
  await program.server.close();
  await program.data.close();
  const cipher = rows.text.match(CIPHER_FORM)?.[0];
  if (cipher === undefined) {
    throw new Error('no row holds a stored key');
  }
  storedCipher = cipher;
  files = await searchFiles(program.root, [...PIECES, storedCipher]);
}

/** Stops the journey when the search would take the proof's own folder for a leak. */
function refuseClash(clashing: string[], withWhat: string): void {
  if (clashing.length === 0) {
    return;
  }
  const names = new Set(clashing.map((piece) => nameOfKey(piece, KEYS)));
  throw new Error(
    `${withWhat} holds or may hold pieces of the made-up keys: ${[...names].join(', ')}. The ` +
      "program repeats its folder's path in answers, in the journal and in the database's files, " +
      'and the search would report that as a leak, in some runs only where the random part of the ' +
      'name is involved. Change the made-up key, or FENCE and ROOT_NAME in real-program.ts; do ' +
      'not loosen the search.',
  );
}

async function journey(): Promise<void> {
  refuseClash(
    PIECES.filter((piece) => piece.includes(FENCE) || ROOT_NAME.includes(piece)),
    "the name of the proof's folder",
  );
  capture = captureOutput();
  try {
    writeMarks();
    echo = await startEchoService();
    traces.closers.push(echo.close);
    other = await startEchoService();
    traces.closers.push(other.close);
    job = callingJob();
    program = await startRealProgram(traces, [job.kind]);
    refuseClash(
      PIECES.filter((piece) => program.root.includes(piece)),
      "the path of the proof's folder",
    );
    await askWithoutServices();
    const ids = await addServices();
    await changeKey(ids.google);
    await failChecks(ids);
    countedFrom = answers.length;
    await askWithKeys(ids);
    await passCheck(ids);
    await probeRedirect();
    await chooseAndRemove(ids);
    const project = await askProject(ask, program);
    run = await workJob({ ask, echo, program, job });
    const choice = { serviceId: ids['openai-compatible'], modelId: MODEL_ID };
    const { lastEventId } = run.ended;
    translation = await askTranslation({ ask, echo, project, choice, lastEventId });
    const events = await ask(200, 'GET', '/machine/events', { stream: true });
    expect(events.body.includes(MACHINE_PING_EVENT), 'the first event is a ping').toBe(true);
    countedUntil = answers.length;
    await failAndReadRows();
    await stopAndReadFiles();
  } finally {
    capture.restore();
  }
}

beforeAll(journey, JOURNEY_LIMIT_MS);

/** The names of the keys the text holds a piece of, and whether it holds a stored key's form. */
function foundIn(text: string): string[] {
  return [...keysIn(text, KEYS), ...(CIPHER_FORM.test(text) ? ['the form of a stored key'] : [])];
}

test('what the process printed was captured', () => {
  const printed = capture.text();
  expect(printed.includes(ERROR_MARK), 'an error given to the console').toBe(true);
  expect(printed.includes(CAUSE_MARK), "that error's cause").toBe(true);
  expect(printed.includes(BYTES_MARK), 'bytes written to a stream').toBe(true);
});

test('every route of the backend was asked', () => {
  const routes = program.app.routes.map(({ method, path }) => `${method} ${path}`);
  if (countedFrom === null || countedUntil === null) {
    throw new Error('the journey did not reach its counted part');
  }
  const counted = answers.slice(countedFrom, countedUntil);
  const asked = new Set(counted.map(({ method, route }) => `${method} ${route}`));
  expect(
    routes.filter((route) => !asked.has(route)),
    UNASKED_ROUTE_MESSAGE,
  ).toEqual([]);
  const everAsked = answers.map(({ method, route }) => `${method} ${route}`);
  expect(everAsked.filter((route) => !routes.includes(route))).toEqual([]);
});

test('each check of a service ended as the mode of the echo service says', () => {
  const expected = serviceKind.options.flatMap((kind) =>
    checkRows().map(({ mode, word }) => ({ kind, mode, word })),
  );
  expect(checked).toEqual(expected);
});

test("a run's job failed through the echo service, and its words were kept with no key", () => {
  const seen = { journal: program.journal, job, keys: KEYS };
  expect(factsOf(run, seen)).toEqual(EXPECTED_FACTS);
});

test('the translation a route asked for called the model through the echo service', () => {
  const status = shown(translation.job?.status ?? null, KEYS);
  const errorClass = shown(translation.job?.errorClass ?? null, KEYS);
  expect({ status, errorClass }).toEqual({ status: 'failed', errorClass: 'refusal' });
  const calls = translation.requests.map(({ path, wasEchoed, key }) => ({
    isChat: path.endsWith('/chat/completions'),
    wasEchoed,
    key: nameOfKey(key, KEYS),
  }));
  // One for each try of the job.
  const call = { isChat: true, wasEchoed: true, key: 'awkward' };
  expect(calls).toEqual([call, call, call]);
});

test('no answer holds a key or the text of a stored one', () => {
  const holding = answers.map(({ method, route, text }) => ({
    route: `${method} ${route}`,
    found: foundIn(text),
  }));
  expect(holding.filter(({ found }) => found.length > 0)).toEqual([]);
  expect(answers.length).toBe(sent);
});

test('neither the journal nor the output holds a key or the text of a stored one', () => {
  const journal = program.journal.join('');
  expect(foundIn(journal)).toEqual([]);
  expect(foundIn(capture.text())).toEqual([]);
  // The two requests after the table went: without their records the journal proves little.
  const records = journal.split('backend: unexpected error').length - 1;
  expect(records).toBeGreaterThanOrEqual(2);
  // Only PostgreSQL writes these lines, and the clusters are made with `--locale=C`.
  const ready = 'database system is ready to accept connections';
  expect(journal.includes(ready), "PostgreSQL's line of its start").toBe(true);
  expect(journal.includes('STATEMENT:'), "PostgreSQL's line of a failed query").toBe(true);
});

test('no row of the database holds a key', () => {
  expect(keysIn(rows.text, KEYS)).toEqual([]);
  // Read while the job's role waited: its hold is gone by the end of the run.
  expect(keysIn(run.rowsAtHold.text, KEYS)).toEqual([]);
  expect(CIPHER_FORM.test(rows.text), 'the rows hold a stored key').toBe(true);
  // The rows are read as an echoing refusal left them: google, openrouter and anthropic.
  expect(rows.text.split('bad_response').length - 1).toBe(3);
  const filledTables = rows.tables.filter((table) => table.rows > 0).map((table) => table.name);
  expect(filledTables).toEqual(
    expect.arrayContaining([
      'public.model_services_gone',
      'public.model_service_models',
      'public.model_choices',
      'public.runs',
      'public.jobs',
      'public.job_attempts',
      'public.model_calls',
      // The payloads the event stream sends are among the rows searched.
      'public.events',
    ]),
  );
});

test('no byte the program stored holds a key', () => {
  const leaks = files.hits.filter(({ needle }) => needle !== storedCipher);
  // One entry for a file and a key: a whole key is found as each of its pieces.
  const told = leaks.map(
    ({ file, needle }) => `${nameOfKey(needle, KEYS)} in ${shown(file, KEYS)}`,
  );
  expect([...new Set(told)]).toEqual([]);
  // The stored key's own text is found, so the search does read the database's files.
  expect(files.hits.length).toBeGreaterThan(0);
  expect(files.files).toBeGreaterThan(0);
  expect(files.bytes).toBeGreaterThan(0);
});

test('the keys travelled and the service wrote them back', () => {
  const echoed = echo.requests.filter(({ mode, wasEchoed }) => mode === 'fail' && wasEchoed);
  expect(new Set(echoed.map(({ key }) => nameOfKey(key, KEYS)))).toEqual(
    new Set(['plain', 'awkward', 'changed']),
  );
  expect(new Set(echoed.map(({ header }) => header))).toEqual(
    new Set(['authorization', 'x-api-key', 'x-goog-api-key']),
  );
});

test('no key reached the other service', () => {
  expect(other.requests.length).toBe(1);
  const [landed] = other.requests;
  expect(shown(landed?.path ?? null, KEYS)).toBe(`/v1${LANDING_PATH}`);
  expect(landed?.header).toBe(null);
});
