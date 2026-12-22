import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { events } from '@mythori/data/database/index.ts';
import type { EventInput } from '@mythori/data/events/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { readFrames } from '@mythori/data/test-stream/index.ts';
import { DATABASE_OPENING, LOCATION_NEEDED } from '@mythori/shared/contract/location.ts';
import { streamEvent, WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { LOOPBACK_HOST } from '../../src/system/listen.ts';
import { fakeData, readyBacking } from '../location/fake-data.ts';
import { FRAME_WAIT_MS, liveBackend, SOCKET_TEST_TIMEOUT_MS } from './live-backend.ts';

type LiveBackend = Awaited<ReturnType<typeof liveBackend>>;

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

/** The events among the frames, as the stream sent them. */
function eventsOf(frames: readonly string[]) {
  const sent = frames.filter((frame) => frame.startsWith('id: '));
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

describe('the event stream before the database is ready', () => {
  function ask(answer: LocationAnswer, headers: Record<string, string>): Promise<Response> {
    const local = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: HANDLE_PORT };
    const host = `${LOOPBACK_HOST}:${HANDLE_PORT}`;
    const app = buildApp(local, { ...readyBacking(), data: fakeData(answer) });
    const request = new Request(`http://${host}${EVENTS_PATH}`, { headers: { host, ...headers } });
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

  beforeAll(async () => {
    backend = await liveBackend(database);
  });

  // The next test counts listeners: none of this one's is left to fall away meanwhile.
  afterEach(async () => {
    leave.abort();
    await untilListeners(backend, 0);
    expectQuietJournal(backend);
  }, SOCKET_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await backend?.close();
  });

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
  });

  afterAll(async () => {
    await backend?.close();
  });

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
