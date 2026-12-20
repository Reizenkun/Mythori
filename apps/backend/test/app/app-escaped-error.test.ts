import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { sse, status } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import { LOOPBACK_HOST, listenLoopback } from '../../src/system/listen.ts';
import type { ListeningServer, LocalAddress } from '../../src/types/launch.ts';
import { readyBacking } from '../location/fake-data.ts';

const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const WINDOW_HEADERS = { [LAUNCH_TOKEN_HEADER]: TOKEN, origin: WINDOW_ORIGIN };

// Stands for an error's text that must stay out of the answer: a failed query's message carries
// its parameters, a service key's cipher among them.
const MARKER = 'cipher-0f9e8d7c6b5a';

const UNEXPECTED_BODY = { error: { code: 'server.unexpected' } };

// An error that escapes the app and nothing catches leaves its request unanswered: the fetch's
// own limit ends it before vitest's, with the reason.
const ANSWER_LIMIT_MS = 5_000;
// A test asks twice: the request, then the health route.
const TEST_LIMIT_MS = 3 * ANSWER_LIMIT_MS;

function fail(text: string): never {
  throw new Error(text);
}

function throwNull(): never {
  throw null;
}

// Elysia reads the code of a thrown null or undefined before any hook sees it, and fails there
// with a TypeError of its own: the thrown value never reaches a hook, and the record holds
// Elysia's error. The rows that expect these texts fail on the day Elysia hands the value on.
const NULL_READ = "TypeError: Cannot read properties of null (reading 'code')";
const UNDEFINED_READ = "TypeError: Cannot read properties of undefined (reading 'code')";

// Characters past Latin-1, which an answer's header cannot carry.
const NON_LATIN1_NAME = 'file-Ā一.txt';
// A character inside Latin-1 but outside ASCII, which a header carries.
const LATIN1_VALUE = 'café';

// Elysia reads any object with a `next` function as a stream. An iterator helper is no generator,
// so the hook of unexpected errors leaves it to Elysia, which reads its first chunk unguarded.
function failingIterator() {
  return [1, 2].values().map(() => fail(MARKER));
}

function* nullGenerator() {
  yield throwNull();
}

async function* asyncNullGenerator() {
  yield throwNull();
}

const encoder = new TextEncoder();
const WHOLE_BODY = 'one;two;';

type Ending = 'ends' | 'fails' | 'fails with null';

/** A body that gives the chunks, then ends, fails with the marker, or fails with null. */
function bodyOf(chunks: string[], ending: Ending): ReadableStream<Uint8Array> {
  const left = [...chunks];
  return new ReadableStream({
    pull: (controller) => {
      const chunk = left.shift();
      if (chunk !== undefined) {
        controller.enqueue(encoder.encode(chunk));
      } else if (ending === 'ends') {
        controller.close();
      } else {
        controller.error(ending === 'fails' ? new Error(MARKER) : null);
      }
    },
  });
}

// How long a slow handler goes on after it has started: its client leaves meanwhile.
const SLOW_ANSWER_MS = 400;
// A handler that never starts, or a body nobody cancels, would hold a test until vitest's own
// limit, with no word on why.
const WAIT_LIMIT_MS = 5_000;

// The start of each handler a client leaves, and the cancel of each stalled body, by path.
const starts = new Map<string, () => void>();
const cancels = new Map<string, (reason: unknown) => void>();

/** Resolves when the handler of the path starts next. */
function startOf(path: string): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  starts.set(path, resolve);
  return promise;
}

function started(path: string): void {
  starts.get(path)?.();
}

/** Resolves when the body the path answers with next is cancelled. */
function cancelOf(path: string): Promise<unknown> {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  cancels.set(path, resolve);
  return promise;
}

/** A body whose first chunk never comes; its cancel is told to the test through cancelOf. */
function stalledBody(path: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull: () => new Promise<void>(() => undefined),
    cancel: (reason) => {
      cancels.get(path)?.(reason);
    },
  });
}

/** Waits for the promise, or rejects with what did not happen once the limit has passed. */
function within<Value>(promise: Promise<Value>, whatDidNotHappen: string): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${whatDidNotHappen} within ${WAIT_LIMIT_MS} ms`));
    }, WAIT_LIMIT_MS);
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

describe('an error that escapes the app, on a real port', { timeout: TEST_LIMIT_MS }, () => {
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
    // The hooks stand for a part's own hooks that fail; each fails on its own path only.
    const app = buildApp(local, readyBacking(), write)
      .onError(({ code }) => {
        if (code === 'NOT_FOUND') {
          fail(MARKER);
        }
      })
      .mapResponse({ as: 'global' }, ({ path }) => {
        if (path === '/api/global-map-throws') {
          fail(MARKER);
        }
      })
      .get('/api/throws-null', () => {
        throw null;
      })
      .get('/api/throws-undefined', () => {
        throw undefined;
      })
      .get('/api/async-throws-null', async () => {
        throw null;
      })
      .get('/api/before-throws-null', () => 'ok', {
        beforeHandle: () => {
          throw null;
        },
      })
      .get('/api/map-throws', () => 'ok', { mapResponse: () => fail(MARKER) })
      .get('/api/global-map-throws', () => 'ok')
      .get('/api/async-map-throws', () => 'ok', { mapResponse: async () => fail(MARKER) })
      .get('/api/map-throws-null', () => 'ok', {
        mapResponse: () => {
          throw null;
        },
      })
      .get('/api/iterator-throws', () => failingIterator())
      .get('/api/sync-stream-null', function* () {
        yield throwNull();
      })
      .get('/api/async-stream-null', async function* () {
        yield throwNull();
      })
      .get('/api/plain-generator-null', () => nullGenerator())
      .get('/api/events-null', () => sse(asyncNullGenerator()))
      .get('/api/iterator-null', () => [1, 2].values().map(() => throwNull()))
      .get(
        '/api/teapot-error-throws',
        () => {
          throw status(418, 'teapot');
        },
        { error: () => fail(MARKER) },
      )
      .get('/api/head-non-latin1', ({ set }) => {
        set.headers['content-disposition'] = `attachment; filename="${NON_LATIN1_NAME}"`;
        return 'ok';
      })
      .get('/api/head-line-break', ({ set }) => {
        set.headers['x-note'] = 'a\nb';
        return 'ok';
      })
      .get('/api/head-control', ({ set }) => {
        set.headers['x-note'] = 'a\x01b';
        return 'ok';
      })
      .get('/api/head-name-space', ({ set }) => {
        set.headers['x note'] = 'ab';
        return 'ok';
      })
      .get('/api/status-99', ({ set }) => {
        set.status = 99;
        return 'ok';
      })
      .get('/api/status-1000', ({ set }) => {
        set.status = 1000;
        return 'ok';
      })
      .get('/api/response-control', () => new Response('ok', { headers: { 'x-note': 'a\x01b' } }))
      .get('/api/cookies', ({ cookie, set }) => {
        cookie.first?.set({ value: '1' });
        cookie.second?.set({ value: '2' });
        set.headers['x-name'] = LATIN1_VALUE;
        return 'ok';
      })
      .get('/api/response-fails-first', () => new Response(bodyOf([], 'fails')))
      .get('/api/stream-fails-first', () => bodyOf([], 'fails'))
      .get('/api/response-fails-later', () => new Response(bodyOf(['first;'], 'fails')))
      .get('/api/stream-fails-later', () => bodyOf(['first;'], 'fails'))
      .get('/api/response-null-later', () => new Response(bodyOf(['first;'], 'fails with null')))
      .get('/api/response-null-first', () => new Response(bodyOf([], 'fails with null')))
      .get('/api/response-whole', () => new Response(bodyOf(['one;', 'two;'], 'ends')))
      .get('/api/response-stalled', () => {
        started('/api/response-stalled');
        return new Response(stalledBody('/api/response-stalled'));
      })
      .get('/api/stream-stalled', () => {
        started('/api/stream-stalled');
        return stalledBody('/api/stream-stalled');
      })
      .get('/api/response-stalled-late', async () => {
        started('/api/response-stalled-late');
        await delay(SLOW_ANSWER_MS);
        return new Response(stalledBody('/api/response-stalled-late'));
      })
      .get('/api/stream-stalled-late', async () => {
        started('/api/stream-stalled-late');
        await delay(SLOW_ANSWER_MS);
        return stalledBody('/api/stream-stalled-late');
      })
      // Its text holds no async, no await and no call right after return or the arrow: Elysia
      // does not await it, and hands the hook the Promise itself.
      .get('/api/promise-response-fails-first', () => {
        const pending = Promise.resolve(new Response(bodyOf([], 'fails')));
        return pending;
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

  // The hook of unexpected errors answers a mapResponse that throws an Error first and writes one
  // record; mapResponse then fails again on that answer, which the listener answers and journals.
  // Only a null that the route itself or another hook throws fails inside Elysia, before any error
  // hook: the listener alone writes, and its record holds Elysia's TypeError. A null that a
  // stream, a body or a stored Promise fails with reaches the hook, which journals it as itself.
  test.each([
    ['a route throws null', '/api/throws-null', 1, NULL_READ],
    ['a route throws undefined', '/api/throws-undefined', 1, UNDEFINED_READ],
    ['an async route throws null', '/api/async-throws-null', 1, NULL_READ],
    ['a hook before the handler throws null', '/api/before-throws-null', 1, NULL_READ],
    ["a route's mapResponse throws", '/api/map-throws', 2, MARKER],
    ['a global mapResponse throws', '/api/global-map-throws', 2, MARKER],
    ['an async mapResponse throws', '/api/async-map-throws', 2, MARKER],
    ['a mapResponse throws null', '/api/map-throws-null', 1, NULL_READ],
    [
      'an iterator a plain function returns fails before its first chunk',
      '/api/iterator-throws',
      1,
      MARKER,
    ],
    ['a later error hook throws on a thrown status', '/api/teapot-error-throws', 1, MARKER],
    ['a later error hook throws on an unknown path', '/api/nowhere', 1, MARKER],
    [
      'a sync generator throws null before its first chunk',
      '/api/sync-stream-null',
      1,
      '\n  a thrown null\n',
    ],
    [
      'an async generator throws null before its first chunk',
      '/api/async-stream-null',
      1,
      '\n  a thrown null\n',
    ],
    [
      'a generator a plain function returns throws null before its first chunk',
      '/api/plain-generator-null',
      1,
      '\n  a thrown null\n',
    ],
    [
      'an event stream of an async generator throws null before its first chunk',
      '/api/events-null',
      1,
      '\n  a thrown null\n',
    ],
    // The one form whose null reaches the listener as it was thrown: Elysia reads the iterator's
    // first chunk outside its error handling.
    [
      'an iterator a plain function returns throws null before its first chunk',
      '/api/iterator-null',
      1,
      '\n  a thrown null\n',
    ],
    ['a Response whose body fails before its first chunk', '/api/response-fails-first', 1, MARKER],
    [
      'a returned ReadableStream that fails before its first chunk',
      '/api/stream-fails-first',
      1,
      MARKER,
    ],
    [
      'a Promise of a Response whose body fails before its first chunk',
      '/api/promise-response-fails-first',
      1,
      MARKER,
    ],
    [
      'a Response whose body fails with null before its first chunk',
      '/api/response-null-first',
      1,
      '\n  a thrown null\n',
    ],
  ])(
    '%s: answered with the code only and the window header, journaled, and the server goes on',
    async (_name, path, recordCount, recordText) => {
      const answer = await ask(path, { headers: WINDOW_HEADERS });
      const text = await answer.text();
      expect(answer.status).toBe(500);
      expect(JSON.parse(text)).toEqual(UNEXPECTED_BODY);
      expect(text).not.toContain(MARKER);
      expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
      expect(records).toHaveLength(recordCount);
      for (const record of records) {
        expect(record).toContain(`GET ${path}\n`);
      }
      expect(records.join('')).toContain(recordText);
      const health = await ask('/api/health', { headers: WINDOW_HEADERS });
      expect(health.status).toBe(200);
    },
  );

  // The server writes an answer's head after the app has answered: a status or a header Node
  // refuses fails there, past every hook of the app.
  test.each([
    ['a header value past Latin-1', '/api/head-non-latin1'],
    ['a header value with a line break', '/api/head-line-break'],
    ['a header value with a control character', '/api/head-control'],
    ['a header name with a space', '/api/head-name-space'],
    ['the status 99', '/api/status-99'],
    ['the status 1000', '/api/status-1000'],
    ['a returned Response whose header holds a control character', '/api/response-control'],
  ])(
    'an answer whose head holds %s is answered as an unexpected error, and the server goes on',
    async (_name, path) => {
      const answer = await ask(path, { headers: WINDOW_HEADERS });
      const text = await answer.text();
      expect(answer.status).toBe(500);
      expect(text).toBe(JSON.stringify(UNEXPECTED_BODY));
      expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(`GET ${path}\n`);
      const health = await ask('/api/health', { headers: WINDOW_HEADERS });
      expect(health.status).toBe(200);
    },
  );

  test('an answer with two cookies and a Latin-1 header is sent as it is', async () => {
    const answer = await ask('/api/cookies', { headers: WINDOW_HEADERS });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe('ok');
    const cookies = answer.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatch(/^first=1/);
    expect(cookies[1]).toMatch(/^second=2/);
    // Node sends a header's text as UTF-8, and fetch reads each byte of it as one character.
    const sent = Buffer.from(answer.headers.get('x-name') ?? '', 'latin1').toString('utf8');
    expect(sent).toBe(LATIN1_VALUE);
    expect(records).toEqual([]);
  });

  test('a Response whose body fails after its first chunk breaks off, journaled once', async () => {
    // Measured: the server breaks the connection before the head reaches the client, so the
    // fetch itself rejects; where the head does arrive, the read of the body rejects.
    const read = ask('/api/response-fails-later', { headers: WINDOW_HEADERS }).then((answer) =>
      answer.text(),
    );
    await expect(read).rejects.toThrow();
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('GET /api/response-fails-later\n');
    expect(records[0]).toContain(MARKER);
  });

  // The client leaves once the handler has started: a slow handler is still running then.
  test.each([
    ['a Response whose first chunk never comes', '/api/response-stalled'],
    ['a returned ReadableStream whose first chunk never comes', '/api/stream-stalled'],
    ['a Response that comes after the client left', '/api/response-stalled-late'],
    ['a returned ReadableStream that comes after the client left', '/api/stream-stalled-late'],
  ])(
    '%s is cancelled when the client leaves, with no record, and the server goes on',
    async (_name, path) => {
      const handlerStarted = startOf(path);
      const cancelled = cancelOf(path);
      const client = new AbortController();
      const leaving = fetch(`${base}${path}`, { headers: WINDOW_HEADERS, signal: client.signal });
      await within(handlerStarted, 'the handler did not start');
      client.abort();
      await expect(leaving).rejects.toThrow();
      await within(cancelled, 'the body was not cancelled');
      expect(records).toEqual([]);
      const health = await ask('/api/health', { headers: WINDOW_HEADERS });
      expect(health.status).toBe(200);
    },
  );

  /** What the fetch, or the read of its body, rejected with; it fails the row when nothing did. */
  async function brokenOff(path: string, headers: Record<string, string>): Promise<unknown> {
    try {
      await (await ask(path, { headers })).text();
    } catch (error) {
      return error;
    }
    throw new Error(`the answer of ${path} arrived whole`);
  }

  test('a returned ReadableStream that fails after its first chunk breaks off, and one record holds the error', async () => {
    const failure = await brokenOff('/api/stream-fails-later', WINDOW_HEADERS);
    // Rejected by the broken connection, not by the fetch's own limit.
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).not.toBe('TimeoutError');
    expect(records.filter((record) => record.includes(MARKER))).toHaveLength(1);
  });

  test('a returned ReadableStream that fails after its first chunk ends there for a request without the window origin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const answer = await ask('/api/stream-fails-later', {
        headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
      });
      expect(await answer.text()).toBe('first;');
      expect(records.filter((record) => record.includes(MARKER))).toHaveLength(1);
      expect(inspect(warn.mock.calls)).not.toContain(MARKER);
    } finally {
      warn.mockRestore();
    }
  });

  test('a Response whose body fails with null after its first chunk breaks off, and its record names the null', async () => {
    const failure = await brokenOff('/api/response-null-later', WINDOW_HEADERS);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).not.toBe('TimeoutError');
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('\n  a thrown null\n');
  });

  test('a healthy Response arrives whole, with no record', async () => {
    const answer = await ask('/api/response-whole', { headers: WINDOW_HEADERS });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe(WHOLE_BODY);
    expect(records).toEqual([]);
  });

  test('of a request without the window origin is answered without the window header', async () => {
    const answer = await ask('/api/throws-null', { headers: { [LAUNCH_TOKEN_HEADER]: TOKEN } });
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual(UNEXPECTED_BODY);
    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('GET /api/throws-null\n');
  });

  test('of a request without the token is never reached: the refusal comes, and no record', async () => {
    const answer = await ask('/api/throws-null');
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
    expect(records).toEqual([]);
  });
});
