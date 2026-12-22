import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { sse, t } from 'elysia';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../src/app.ts';
import { LOOPBACK_HOST, listenLoopback } from '../src/system/listen.ts';
import type { ListeningServer, LocalAddress } from '../src/types/launch.ts';
import { readyBacking } from './location/fake-data.ts';

const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const WINDOW_HEADERS = { [LAUNCH_TOKEN_HEADER]: TOKEN, origin: WINDOW_ORIGIN };

// Stands for an error's text that must stay out of the answer: a failed query's message carries
// its parameters, a service key's cipher among them.
const MARKER = 'cipher-0f9e8d7c6b5a';

const UNEXPECTED_BODY = { error: { code: 'server.unexpected' } };

// A body whose name is not text, so it fails the probe route's schema.
const REJECTED_BODY = JSON.stringify({ key: 'key', name: 5 });

// A request on the real port that never gets its answer would hold the test until vitest's own
// timeout, with no word on why.
const ANSWER_LIMIT_MS = 5_000;
// A test asks up to twice: the fetch's own limit must end a hung request before vitest's does.
const TEST_LIMIT_MS = 3 * ANSWER_LIMIT_MS;

// A port for requests through app.handle: nothing listens on it, the guard only compares it.
const HANDLE_PORT = 4321;

function fail(text: string): never {
  throw new Error(text);
}

async function* failingFrames() {
  yield fail(MARKER);
}

describe('an unexpected error on a real port', { timeout: TEST_LIMIT_MS }, () => {
  const records: string[] = [];
  const write: JournalWrite = (text) => {
    records.push(text);
  };
  let server: ListeningServer;
  let base: string;

  function ask(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(ANSWER_LIMIT_MS) });
  }

  beforeAll(async () => {
    const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
    const app = buildApp(local, readyBacking(), write)
      .get('/api/throws', () => {
        throw new Error(MARKER);
      })
      .get('/api/stream-throws', function* () {
        yield fail(MARKER);
      })
      .get('/api/events-throw', () => sse(failingFrames()))
      .post('/api/probe', () => ({ status: 'ok' }), {
        body: t.Object({ key: t.String(), name: t.String() }),
      });
    server = await listenLoopback(app, escapedErrorAnswer(local, write));
    local.port = server.port;
    base = `http://${LOOPBACK_HOST}:${server.port}`;
  });

  beforeEach(() => {
    records.length = 0;
  });

  afterAll(async () => {
    await server.close();
  });

  test('is answered with its code only and the window header, and its text goes to the journal', async () => {
    const answer = await ask('/api/throws', { headers: WINDOW_HEADERS });
    const text = await answer.text();
    expect(answer.status).toBe(500);
    expect(text).not.toContain(MARKER);
    expect(JSON.parse(text)).toEqual(UNEXPECTED_BODY);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
    expect(records[0]).toContain('GET /api/throws');
  });

  test('of a request without the token is never reached: the refusal comes, and no record', async () => {
    const answer = await ask('/api/throws');
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
    expect(records).toEqual([]);
  });

  test('leaves the health route answered', async () => {
    const answer = await ask('/api/health', { headers: WINDOW_HEADERS });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ status: 'ok' });
  });

  test('leaves a body that fails its schema to the shared answer, with no record', async () => {
    const answer = await ask('/api/probe', {
      method: 'POST',
      headers: { ...WINDOW_HEADERS, 'content-type': 'application/json' },
      body: REJECTED_BODY,
    });
    expect(answer.status).toBe(422);
    const body = (await answer.json()) as { error: { code: string } };
    expect(body.error.code).toBe('request.invalid');
    expect(records).toEqual([]);
  });

  test('of a sync generator before its first chunk is answered, and the server goes on', async () => {
    const answer = await ask('/api/stream-throws', { headers: WINDOW_HEADERS });
    const text = await answer.text();
    expect(answer.status).toBe(500);
    expect(text).not.toContain(MARKER);
    expect(JSON.parse(text)).toEqual(UNEXPECTED_BODY);
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
    const health = await ask('/api/health', { headers: WINDOW_HEADERS });
    expect(health.status).toBe(200);
  });

  test('of an event stream a route returns, before its first chunk, is answered, and the server goes on', async () => {
    const answer = await ask('/api/events-throw', { headers: WINDOW_HEADERS });
    const text = await answer.text();
    expect(answer.status).toBe(500);
    expect(text).not.toContain(MARKER);
    expect(JSON.parse(text)).toEqual(UNEXPECTED_BODY);
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
    const health = await ask('/api/health', { headers: WINDOW_HEADERS });
    expect(health.status).toBe(200);
  });
});

describe('the journal of an app built without one', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('is standard error', async () => {
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: HANDLE_PORT };
    const app = buildApp(local, readyBacking()).get('/api/throws', () => {
      throw new Error(MARKER);
    });
    const host = `${LOOPBACK_HOST}:${HANDLE_PORT}`;
    const request = new Request(`http://${host}/api/throws`, {
      headers: { host, [LAUNCH_TOKEN_HEADER]: TOKEN },
    });
    const answer = await app.handle(request);
    expect(answer.status).toBe(500);
    const written = stderrWrite.mock.calls.map(([text]) => String(text)).join('');
    expect(written).toContain(MARKER);
  });
});
