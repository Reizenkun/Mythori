import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { events, jobs, runs } from '@mythori/data/database/index.ts';
import type { EventInput } from '@mythori/data/events/index.ts';
import type { JobKind, LeadLock } from '@mythori/data/queue/index.ts';
import { createQueue } from '@mythori/data/queue/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { readFrames } from '@mythori/data/test-stream/index.ts';
import { DATABASE_OPENING, LOCATION_NEEDED } from '@mythori/shared/contract/location.ts';
import {
  RUN_NONE,
  RUN_PATH,
  runSnapshot,
  runStateAnswer,
} from '@mythori/shared/contract/run-api.ts';
import { streamEvent, WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { RunAction, RunReport, RunSnapshot } from '@mythori/shared/types/runs.ts';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { LOOPBACK_HOST } from '../../src/system/listen.ts';
import { fakeData, readyBacking } from '../location/fake-data.ts';
import { FRAME_WAIT_MS, liveBackend, SOCKET_TEST_TIMEOUT_MS } from './live-backend.ts';
import { addJob, heldKind, jobLeftAtWork, lockRow, statusOf } from './progress-jobs.ts';

type LiveBackend = Awaited<ReturnType<typeof liveBackend>>;
type Stream = Awaited<ReturnType<typeof openStream>>;

const EVENTS_PATH = '/api/events';
const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
// A port for requests through app.handle: nothing listens on it, the guard only compares it.
const HANDLE_PORT = 4321;

const SUGGESTED = resolve('program', 'data');
const NEEDED: LocationAnswer = { state: 'needed', suggested: SUGGESTED, earlier: null };
const OPENING: LocationAnswer = { state: 'opening', folder: resolve('chosen') };

// How long the end of a client's read may take to reach the hub: the socket's close and the
// server's abort of the request, all in this process. Under the stream's next ping, 15 s after its
// first, which would end a stream that is deaf to its request's end too.
const CANCEL_SEEN_WAIT_MS = 10_000;
const POLL_MS = 10;
const DATA_LINE = 'data: ';
const PING_FRAME = /^event: ping\ndata: \d+$/;
// Longer than ten waits for a frame, for the test that makes many waits one after another.
const RUN_TEST_TIMEOUT_MS = 10 * FRAME_WAIT_MS + 10_000;
// Not the sum of a row's waits: the longest row makes more than eight, each named and under
// FRAME_WAIT_MS. A row whose waits together pass this limit fails by the runner, with no wait named.
const PROGRESS_TEST_TIMEOUT_MS = 8 * FRAME_WAIT_MS + 10_000;
// The listener's close and the loop's stop, which passes its loop by after 20 s, and room.
const BACKEND_CLOSE_TIMEOUT_MS = 60_000;

const NO_JOBS: RunReport = {
  jobs: 0,
  done: 0,
  failed: 0,
  stale: 0,
  split: 0,
  cancelled: 0,
  waiting: 0,
  running: 0,
  left: 0,
  unlisted: 0,
  reasons: [],
};

let database: TestDatabase;
// Ends every stream a test opened, whatever came of the test.
let leave = new AbortController();

/** What the promise gives; rejects with what did not come when the limit passes first. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(`${what} did not come within ${FRAME_WAIT_MS} ms`));
  }, FRAME_WAIT_MS);
  try {
    return await Promise.race([promise, late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves once the backend's hub has this many listeners; throws when it does not in time. */
async function untilListeners(
  backend: LiveBackend,
  count: number,
  limitMs = FRAME_WAIT_MS,
): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (backend.listeners() !== count) {
    if (performance.now() >= deadline) {
      throw new Error(`${backend.listeners()} listeners, not ${count}, after ${limitMs} ms`);
    }
    await delay(POLL_MS);
  }
}

/** The app wrote nothing to its journal; empties it, so that one failure stays one test's. */
function expectQuietJournal(backend: LiveBackend): void {
  const told = backend.journal.splice(0);
  expect(told).toEqual([]);
}

interface Asked {
  query?: string;
  lastEventId?: number;
}

/** The answer to a request for the stream; its head comes with the first frame. */
async function askStream(backend: LiveBackend, asked: Asked = {}): Promise<Response> {
  const { query = '', lastEventId } = asked;
  const headers = { ...backend.headers };
  if (lastEventId !== undefined) {
    headers['last-event-id'] = String(lastEventId);
  }
  const asking = fetch(`${backend.baseUrl}${EVENTS_PATH}${query}`, {
    headers,
    signal: leave.signal,
  });
  const answer = await within(asking, 'the head of the stream');
  expect(answer.status).toBe(200);
  return answer;
}

/** A stream that has read its first ping: from then on it hears what is published. */
async function openStream(backend: LiveBackend, asked: Asked = {}) {
  const frames = readFrames(await askStream(backend, asked));
  const [first] = await frames.until((read) => read.length >= 1, FRAME_WAIT_MS);
  expect(first).toMatch(PING_FRAME);
  return frames;
}

/** The events among the frames, stored and fleeting ones, as the stream sent them. */
function eventsOf(frames: readonly string[]) {
  const sent = frames.filter((frame) => !PING_FRAME.test(frame));
  return sent.map((frame) => {
    const dataLine = frame.split('\n').find((line) => line.startsWith(DATA_LINE));
    return streamEvent.parse(JSON.parse(dataLine?.slice(DATA_LINE.length) ?? ''));
  });
}

function paused(runId: number, channel: string = WORK_CHANNEL): EventInput<'run.state'> {
  const { workspaceId } = database;
  return { workspaceId, channel, type: 'run.state', payload: { runId, state: 'paused' } };
}

/** Publishes the event through the backend's hub and gives it as the stream sends it. */
async function publish(backend: LiveBackend, event: EventInput<'run.state'>) {
  const { id, channel, type, payload, createdAt } = await backend.data.hub.publish(event);
  if (id === null) {
    throw new Error('the published event was given no id');
  }
  return { id, channel, type, payload, createdAt };
}

/** Asks for the run, or with an action calls its control: the status and the body of the answer. */
async function askRun(backend: LiveBackend, action?: string) {
  const { baseUrl, headers } = backend;
  const asking =
    action === undefined
      ? fetch(`${baseUrl}${RUN_PATH}`, { headers })
      : fetch(`${baseUrl}${RUN_PATH}/${action}`, { method: 'POST', headers });
  const what = action === undefined ? 'the snapshot' : `the answer to ${action}`;
  const answer = await within(asking, what);
  const body: unknown = await within(answer.json(), `the body of ${what}`);
  return { status: answer.status, body };
}

/** Calls the run's control and gives the run's id; the call must be answered with 200. */
async function controlRun(backend: LiveBackend, action: RunAction): Promise<number> {
  const { status, body } = await askRun(backend, action);
  expect(status).toBe(200);
  return runStateAnswer.parse(body).runId;
}

async function readSnapshot(backend: LiveBackend): Promise<RunSnapshot> {
  const { status, body } = await askRun(backend);
  expect(status).toBe(200);
  return runSnapshot.parse(body);
}

/** Reads the snapshot until as many jobs of the run are at work; the last one read, if too late. */
async function untilAtWork(backend: LiveBackend, count: number): Promise<RunSnapshot> {
  const deadline = performance.now() + FRAME_WAIT_MS;
  for (;;) {
    const shown = await readSnapshot(backend);
    if (shown.run?.report.running === count || performance.now() >= deadline) {
      expect(shown.run?.report.running).toBe(count);
      return shown;
    }
    await delay(POLL_MS);
  }
}

/** What each event among the frames tells: its type, and with a run's state the state. */
function toldBy(frames: readonly string[]): string[] {
  return eventsOf(frames).map(({ type, payload }) =>
    type === 'run.state' ? `${type} ${runStateAnswer.parse(payload).state}` : type,
  );
}

/**
 * Waits until the stream has told as many events as are listed, all since it was opened, and gives
 * them. They must be those listed, in any order: a call of the control and the loop publish on
 * their own, so nothing says which of their events comes first.
 */
async function untilTold(stream: Stream, listed: readonly string[]) {
  const frames = await stream.until((read) => toldBy(read).length >= listed.length, FRAME_WAIT_MS);
  expect(toldBy(frames).toSorted()).toEqual(listed.toSorted());
  return eventsOf(frames);
}

/** A reader of the answer's body that has read the first ping. */
async function readerPastPing(answer: Response) {
  if (answer.body === null) {
    throw new Error('the answer has no body');
  }
  const reader = answer.body.getReader();
  const { value } = await within(reader.read(), 'the first ping');
  expect(new TextDecoder().decode(value)).toContain('event: ping');
  return reader;
}

/** Reads on until the body ends or breaks: a connection the server cut comes to a client as either. */
async function untilEnd(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    for (;;) {
      const { done } = await reader.read();
      if (done) {
        return;
      }
    }
  } catch {
    // The connection was cut: the read has ended.
  }
}

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(() => {
  leave = new AbortController();
});

afterEach(() => {
  leave.abort();
});

describe.each([
  { method: 'GET', path: EVENTS_PATH },
  { method: 'GET', path: RUN_PATH },
  { method: 'POST', path: `${RUN_PATH}/start` },
  // No such action: the gate and the guard come before the check of the request.
  { method: 'POST', path: `${RUN_PATH}/bogus` },
])('$method $path before the database is ready', ({ method, path }) => {
  function ask(answer: LocationAnswer, headers: Record<string, string>): Promise<Response> {
    const local = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: HANDLE_PORT };
    const host = `${LOOPBACK_HOST}:${HANDLE_PORT}`;
    const app = buildApp(local, { ...readyBacking(), data: fakeData(answer) });
    const init = { method, headers: { host, ...headers } };
    const request = new Request(`http://${host}${path}`, init);
    return app.handle(request);
  }

  test.each([
    {
      state: NEEDED,
      status: 409,
      error: { code: LOCATION_NEEDED, suggested: SUGGESTED },
    },
    { state: OPENING, status: 503, error: { code: DATABASE_OPENING } },
  ])('is refused with $status while the data folder is $state.state', async (row) => {
    const answer = await ask(row.state, { [LAUNCH_TOKEN_HEADER]: TOKEN });
    expect(answer.status).toBe(row.status);
    expect(await answer.json()).toEqual({ error: row.error });
  });

  test('is refused without the token', async () => {
    const answer = await ask(NEEDED, {});
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });
});

describe('the event stream over a socket', { timeout: SOCKET_TEST_TIMEOUT_MS }, () => {
  let backend: LiveBackend;
  let lead: LeadLock | null = null;

  beforeAll(async () => {
    // Held here, the lead keeps the backend's loop from working the queue: a run of these tests
    // changes by their own calls alone.
    lead = await createQueue(database.db).takeLead(() => undefined);
    expect(lead).not.toBeNull();
    backend = await liveBackend(database);
  }, SOCKET_TEST_TIMEOUT_MS);

  // The next test counts listeners: none of this one's is left to fall away meanwhile.
  afterEach(async () => {
    leave.abort();
    await untilListeners(backend, 0);
    expectQuietJournal(backend);
  }, SOCKET_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await backend?.close();
    await lead?.release();
  }, SOCKET_TEST_TIMEOUT_MS);

  test('begins with a ping', async () => {
    const frames = readFrames(await askStream(backend));
    const [first] = await frames.until((read) => read.length >= 1, FRAME_WAIT_MS);
    expect(first).toMatch(PING_FRAME);
  });

  test('carries a published event with the id of its row in the database', async () => {
    const stream = await openStream(backend);
    const published = await publish(backend, paused(1));
    const frames = await stream.until((read) => eventsOf(read).length >= 1, FRAME_WAIT_MS);
    expect(eventsOf(frames)).toEqual([published]);

    const { db, account } = backend.data;
    const rows = await db.select().from(events).where(eq(events.id, published.id));
    const createdAt = new Date(published.createdAt);
    expect(rows).toEqual([{ ...published, workspaceId: account.workspaceId, createdAt }]);
  });

  test('gives a client that comes back the stored event it missed', async () => {
    const seen = await publish(backend, paused(1));
    const missed = await publish(backend, paused(2));
    const stream = await openStream(backend, { lastEventId: seen.id });
    const frames = await stream.until((read) => eventsOf(read).length >= 1, FRAME_WAIT_MS);
    expect(eventsOf(frames)).toEqual([missed]);
  });

  test('carries only the events of the channels asked for', async () => {
    const stream = await openStream(backend, { query: '?channels=other' });
    await publish(backend, paused(1));
    const other = await publish(backend, paused(2, 'other'));
    const frames = await stream.until((read) => eventsOf(read).length >= 1, FRAME_WAIT_MS);
    expect(eventsOf(frames)).toEqual([other]);
  });

  test('carries every change a control call makes to the run, and the snapshot read after it shows it', {
    timeout: RUN_TEST_TIMEOUT_MS,
  }, async () => {
    const stream = await openStream(backend);
    const refused = { status: 409, body: { error: { code: RUN_NONE } } };
    expect(await askRun(backend, 'pause')).toEqual(refused);

    const runIds = new Set<number>();
    const steps = [
      { action: 'start', state: 'running' },
      { action: 'pause', state: 'paused' },
      { action: 'resume', state: 'running' },
      { action: 'stop', state: 'stopping' },
    ];
    for (const [index, { action, state }] of steps.entries()) {
      const answer = await askRun(backend, action);
      expect(answer).toMatchObject({ status: 200, body: { state } });
      const { runId } = runStateAnswer.parse(answer.body);
      runIds.add(runId);

      const frames = await stream.until((read) => eventsOf(read).length > index, FRAME_WAIT_MS);
      const event = eventsOf(frames)[index];
      expect(event).toMatchObject({ type: 'run.state', payload: { runId, state } });

      const shown = await askRun(backend);
      expect(shown.status).toBe(200);
      const { run, lastEventId } = runSnapshot.parse(shown.body);
      expect(run).toMatchObject({ id: runId, state });
      expect(lastEventId).toBeGreaterThanOrEqual(event?.id ?? Number.NaN);
    }
    expect(runIds.size).toBe(1);
  });

  test('leaves no listener once its client cancels the read', async () => {
    const before = backend.listeners();
    const reader = await readerPastPing(await askStream(backend));
    expect(backend.listeners()).toBe(before + 1);
    await within(reader.cancel(), 'the end of the cancel');
    await untilListeners(backend, before, CANCEL_SEEN_WAIT_MS);
  });
});

describe('the close of the listener', { timeout: SOCKET_TEST_TIMEOUT_MS }, () => {
  let backend: LiveBackend;

  beforeAll(async () => {
    backend = await liveBackend(database);
  }, SOCKET_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await backend?.close();
  }, SOCKET_TEST_TIMEOUT_MS);

  test('ends an open stream and leaves no listener', async () => {
    const reader = await readerPastPing(await askStream(backend));
    expect(backend.listeners()).toBe(1);
    const ended = untilEnd(reader);
    await within(backend.close(), 'the end of the close');
    await within(ended, "the end of the client's read");
    await untilListeners(backend, 0);
    expectQuietJournal(backend);
  });
});

describe("a run's progress with the queue's loop", { timeout: PROGRESS_TEST_TIMEOUT_MS }, () => {
  let backend: LiveBackend | null = null;

  beforeEach(async () => {
    await database.db.delete(events);
    await database.db.delete(jobs);
    await database.db.delete(runs);
  }, SOCKET_TEST_TIMEOUT_MS);

  afterEach(async () => {
    const served = backend;
    backend = null;
    await served?.close();
    if (served !== null) {
      expectQuietJournal(served);
    }
  }, BACKEND_CLOSE_TIMEOUT_MS);

  /** A backend whose loop works the kinds, and its stream past the first ping. */
  async function serve(kinds: readonly JobKind[]) {
    const served = await liveBackend(database, {
      kinds: () => kinds,
      limits: async () => ({ junior: 2 }),
    });
    backend = served;
    return { served, stream: await openStream(served) };
  }

  /** A running run whose one job is at work, and what the stream has told of it. */
  async function withJobInHand() {
    const held = heldKind();
    const job = await addJob(database, 'scope-1');
    const { served, stream } = await serve([held.kind]);
    const runId = await controlRun(served, 'start');
    const told = ['run.state running', 'job.started'];
    const heard = await untilTold(stream, told);
    const started = heard.find(({ type }) => type === 'job.started');
    expect(started).toMatchObject({ id: null, payload: job });
    expect(held.signals).toHaveLength(1);
    return { ...held, job, served, stream, runId, told };
  }

  test('with no kind of job, a run that is started ends, and its report of zeros is told and shown', async () => {
    const { served, stream } = await serve([]);
    const runId = await controlRun(served, 'start');
    const told = await untilTold(stream, ['run.state running', 'run.state ended', 'run.report']);
    const report = told.find(({ type }) => type === 'run.report');
    expect(report?.payload).toEqual({ runId, report: NO_JOBS });

    const { run, jobsAtWork } = await readSnapshot(served);
    expect(run).toMatchObject({ id: runId, state: 'ended', report: NO_JOBS });
    expect(jobsAtWork).toEqual([]);
  });

  test('two jobs are told and shown at work, and done once they end', async () => {
    const { kind, signals, letThrough } = heldKind();
    const added = [await addJob(database, 'scope-1'), await addJob(database, 'scope-2')];
    const { served, stream } = await serve([kind]);
    const runId = await controlRun(served, 'start');
    const atWork = ['run.state running', 'job.started', 'job.started'];
    await untilTold(stream, atWork);
    const working = await untilAtWork(served, 2);
    expect(working.run).toMatchObject({ id: runId, state: 'running' });
    expect(working.jobsAtWork).toEqual(added);
    expect(signals).toHaveLength(2);

    letThrough();
    const ends = ['job.ended', 'job.ended', 'run.state ended', 'run.report'];
    const told = await untilTold(stream, [...atWork, ...ends]);
    const report = told.find(({ type }) => type === 'run.report');
    const counted = { ...NO_JOBS, jobs: 2, done: 2 };
    expect(report?.payload).toEqual({ runId, report: counted });
    const { run, jobsAtWork } = await readSnapshot(served);
    expect(run).toMatchObject({ id: runId, state: 'ended', report: counted });
    expect(jobsAtWork).toEqual([]);
  });

  test('a stop hands the job in hand back, and the run ends with that job waiting', async () => {
    const { served, stream, job, runId, told, signals } = await withJobInHand();
    expect(await controlRun(served, 'stop')).toBe(runId);
    const ends = ['run.state stopping', 'job.ended', 'run.state ended', 'run.report'];
    const heard = await untilTold(stream, [...told, ...ends]);
    const report = heard.find(({ type }) => type === 'run.report');
    expect(report?.payload).toMatchObject({ runId, report: { done: 0, failed: 0, waiting: 1 } });
    const ended = heard.find(({ type }) => type === 'job.ended');
    expect(ended).toMatchObject({ id: null, payload: job });
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(await statusOf(database, job)).toBe('queued');
  });

  test('a pause hands the job back, and a resume starts it again', async () => {
    const { served, stream, job, runId, told, signals, letThrough } = await withJobInHand();
    await controlRun(served, 'pause');
    told.push('run.state paused', 'job.ended');
    await untilTold(stream, told);
    const paused = await untilAtWork(served, 0);
    expect(paused.run).toMatchObject({ id: runId, state: 'paused', report: { waiting: 1 } });

    await controlRun(served, 'resume');
    told.push('run.state running', 'job.started');
    const heard = await untilTold(stream, told);
    const starts = heard.filter(({ type }) => type === 'job.started');
    expect(starts.map(({ payload }) => payload)).toEqual([job, job]);
    expect(signals).toHaveLength(2);

    letThrough();
    await untilTold(stream, [...told, 'job.ended', 'run.state ended', 'run.report']);
    const { run } = await readSnapshot(served);
    const counted = { ...NO_JOBS, jobs: 1, done: 1 };
    expect(run).toMatchObject({ id: runId, state: 'ended', report: counted });
  });

  test('the close of the backend hands the job in hand back, with nothing for the journal', async () => {
    const { served, job, signals } = await withJobInHand();
    await within(served.close(), 'the end of the close');
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(await statusOf(database, job)).toBe('queued');
    // A loop that was passed by at its limit, and not stopped, has its line there.
    expectQuietJournal(served);
  });

  test('a job a dead worker left at work is told to a page that read it there, when it goes back under a paused run', async () => {
    const { kind, signals } = heldKind();
    const { job, runId } = await jobLeftAtWork(database);
    // The loop's return waits for this row, gives up after 5 s and is tried again 2 s later: until
    // the row is free, the page can only read the job at work.
    const unlock = await lockRow(database, job);
    try {
      const { served, stream } = await serve([kind]);
      const before = await readSnapshot(served);
      expect(before.run).toMatchObject({ id: runId, state: 'paused', report: { running: 1 } });
      expect(before.jobsAtWork).toEqual([job]);

      await unlock();
      const [left] = await untilTold(stream, ['job.ended']);
      expect(left).toMatchObject({ id: null, payload: job });
      const after = await untilAtWork(served, 0);
      expect(after.run).toMatchObject({ id: runId, state: 'paused', report: { waiting: 1 } });
      expect(after.jobsAtWork).toEqual([]);
      expect(await statusOf(database, job)).toBe('queued');
      expect(signals).toEqual([]);

      // Closed first: the loop's close writes how often a refused return came again.
      await within(served.close(), 'the end of the close');
      const refused = served.journal.splice(0);
      const isRefusedReturn = (line: string): boolean =>
        line.startsWith("backend: the queue's loop") &&
        line.includes('could not be returned to the queue');
      expect(refused.filter((line) => !isRefusedReturn(line))).toEqual([]);
    } finally {
      await unlock();
    }
  });
});
