import { getEventListeners } from 'node:events';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { ANSWER_DEADLINE_MS, request } from '../../tools/api/request.ts';
import type { ApiAnswer, ApiCall } from '../../types/api.ts';
import { stallingAnswer, stubFetch } from '../fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const PORT = 4100;
const TOKEN = '0123456789abcdef'.repeat(4);

const HEALTH: ApiCall<{ status: string }> = {
  method: 'GET',
  path: '/api/health',
  answer: z.object({ status: z.string() }),
};

// A path that new URL would read as another host, or as no path of this origin.
const REFUSED_PATHS = [
  'api/health',
  ':80/x',
  '.evil.example/x',
  ' //evil.example/x',
  '@evil.example/x',
  '//evil.example/x',
  '/\\evil.example/x',
  '\\\\evil.example/x',
  '/\t/evil.example/x',
  '/\n/evil.example/x',
  '/\r\\evil.example/x',
  '\t//evil.example/x',
  'http://evil.example/x',
  '',
];
const ACCEPTED_PATHS = ['/api/health', '/api/x?y=1#z', '/', '/a//b', '/a\\b'];

type FetchAnswer = Parameters<typeof stubFetch>[0];

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// Only the rows that need the desktop program install its shell: a row in a browser runs with
// none at all.
let hasFakeShell = false;

function installShell(answer: (command: string) => unknown): void {
  fakeShell(answer);
  hasFakeShell = true;
}

function inDesktop(): void {
  installShell(() => ({ port: PORT, token: TOKEN }));
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stalled(): Promise<Response> {
  return new Promise(() => {});
}

function circular(): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
}

// The call's answer once it has come, and null until then.
function startRequest<T>(call: ApiCall<T>) {
  let answer: ApiAnswer<T> | null = null;
  const done = request(call).then((value) => {
    answer = value;
    return value;
  });
  return { done, answer: () => answer };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  if (hasFakeShell) {
    removeFakeShell();
    hasFakeShell = false;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// First in the file, so that nothing of a fake shell is left: no window, no isTauri, no IPC.
describe('request in a browser', () => {
  test("calls the page's own origin with its cookie and no token", async () => {
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request(HEALTH)).toEqual({ status: 'ok', value: { status: 'ok' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/health');
    expect(calls[0]?.headers.has(LAUNCH_TOKEN_HEADER)).toBe(false);
    expect(calls[0]?.credentials).toBe('same-origin');
  });

  test.each(REFUSED_PATHS.map((path) => ({ path, shown: JSON.stringify(path) })))(
    'the path $shown is invalid_call path',
    async ({ path }) => {
      const calls = stubFetch(() => json(200, { status: 'ok' }));

      expect(await request({ ...HEALTH, path })).toEqual({
        status: 'failed',
        failure: { kind: 'invalid_call', part: 'path' },
      });
      expect(calls).toHaveLength(0);
    },
  );
});

describe('request inside the desktop program', () => {
  test('calls the backend on this machine with the token', async () => {
    inDesktop();
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request(HEALTH)).toEqual({ status: 'ok', value: { status: 'ok' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:4100/api/health');
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
    expect(calls[0]?.credentials).toBe('omit');
  });
});

describe('request', () => {
  test('sends the method and the body as JSON, and follows no redirect', async () => {
    inDesktop();
    const calls = stubFetch(() => json(200, { id: 7 }));

    await request({
      method: 'POST',
      path: '/api/things',
      body: { name: 'a thing' },
      answer: z.object({ id: z.number() }),
    });

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.body).toBe('{"name":"a thing"}');
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.redirect).toBe('error');
  });

  test('a call without a body sends no body and no content type', async () => {
    inDesktop();
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    await request(HEALTH);

    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.body).toBeNull();
    expect(calls[0]?.headers.has('content-type')).toBe(false);
  });

  test.each<{ name: string; answer: FetchAnswer; schema: z.ZodType; result: unknown }>([
    {
      name: '2xx JSON that fits gives the schema output',
      answer: () => json(200, { status: 'ok', extra: 'dropped' }),
      schema: HEALTH.answer,
      result: { status: 'ok', value: { status: 'ok' } },
    },
    {
      name: 'a 2xx empty body is read as undefined',
      answer: () => new Response(null, { status: 204 }),
      schema: z.undefined(),
      result: { status: 'ok', value: undefined },
    },
    {
      name: 'a 2xx empty body that the schema refuses is unreadable',
      answer: () => new Response(null, { status: 200 }),
      schema: HEALTH.answer,
      result: { status: 'failed', failure: { kind: 'unreadable', httpStatus: 200 } },
    },
    {
      name: 'a 2xx body that is not JSON is unreadable',
      answer: () => new Response('<html>ok</html>', { status: 200 }),
      schema: HEALTH.answer,
      result: { status: 'failed', failure: { kind: 'unreadable', httpStatus: 200 } },
    },
    {
      name: 'a 2xx body that does not fit is unreadable',
      answer: () => json(201, { status: 7 }),
      schema: HEALTH.answer,
      result: { status: 'failed', failure: { kind: 'unreadable', httpStatus: 201 } },
    },
    {
      name: 'a 401 with a code is a refusal',
      answer: () => json(401, { error: { code: 'auth.token_invalid' } }),
      schema: HEALTH.answer,
      result: {
        status: 'refused',
        refusal: { httpStatus: 401, code: 'auth.token_invalid', details: {} },
      },
    },
    {
      name: 'a 422 with issues is a refusal',
      answer: () =>
        json(422, {
          error: {
            code: 'request.invalid',
            on: 'body',
            issues: [{ path: 'name', message: 'Required' }],
          },
        }),
      schema: HEALTH.answer,
      result: {
        status: 'refused',
        refusal: {
          httpStatus: 422,
          code: 'request.invalid',
          on: 'body',
          issues: [{ path: 'name', message: 'Required' }],
          details: {},
        },
      },
    },
    {
      name: 'a 409 with more properties is a refusal that carries them',
      answer: () => json(409, { error: { code: 'service.in_use', fields: ['junior', 'middle'] } }),
      schema: HEALTH.answer,
      result: {
        status: 'refused',
        refusal: {
          httpStatus: 409,
          code: 'service.in_use',
          details: { fields: ['junior', 'middle'] },
        },
      },
    },
    {
      name: 'a 500 with a code is a refusal',
      answer: () => json(500, { error: { code: 'server.unexpected' } }),
      schema: HEALTH.answer,
      result: {
        status: 'refused',
        refusal: { httpStatus: 500, code: 'server.unexpected', details: {} },
      },
    },
    {
      name: 'another status with any other body is unreadable with the status',
      answer: () => new Response('<html>Bad Gateway</html>', { status: 502 }),
      schema: HEALTH.answer,
      result: { status: 'failed', failure: { kind: 'unreadable', httpStatus: 502 } },
    },
    {
      // fetch told not to follow a redirect rejects when one comes.
      name: 'a redirect is unreachable',
      answer: (call) =>
        call.redirect === 'error'
          ? Promise.reject(new TypeError('fetch failed'))
          : new Response(null, { status: 302, headers: { location: '/elsewhere' } }),
      schema: HEALTH.answer,
      result: { status: 'failed', failure: { kind: 'unreachable' } },
    },
  ])('$name', async ({ answer, schema, result }) => {
    inDesktop();
    stubFetch(answer);

    expect(await request({ ...HEALTH, answer: schema })).toEqual(result);
  });

  test("without the backend it gives the shell's failure and calls nothing", async () => {
    const failure = { code: 'exited', detail: 'the backend exited with code 3' };
    installShell(() => Promise.reject(failure));
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request(HEALTH)).toEqual({
      status: 'failed',
      failure: { kind: 'no_backend', failure },
    });
    expect(calls).toHaveLength(0);
  });

  test('a fetch that rejects without an abort is unreachable', async () => {
    inDesktop();
    stubFetch(() => Promise.reject(new TypeError('fetch failed')));

    expect(await request(HEALTH)).toEqual({ status: 'failed', failure: { kind: 'unreachable' } });
  });
});

describe("the call's own form", () => {
  test.each([
    { name: 'a BigInt', body: { count: 1n } },
    { name: 'a circular object', body: circular() },
    { name: 'a function', body: () => 'no JSON' },
  ])('a body with $name is invalid_call body, and nothing is asked', async ({ body }) => {
    const shell = vi.fn(() => ({ port: PORT, token: TOKEN }));
    installShell(shell);
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request({ ...HEALTH, method: 'POST', body })).toEqual({
      status: 'failed',
      failure: { kind: 'invalid_call', part: 'body' },
    });
    expect(calls).toHaveLength(0);
    expect(shell).not.toHaveBeenCalled();
  });

  test.each(REFUSED_PATHS.map((path) => ({ path, shown: JSON.stringify(path) })))(
    'the path $shown is invalid_call path inside the desktop program',
    async ({ path }) => {
      inDesktop();
      const calls = stubFetch(() => json(200, { status: 'ok' }));

      expect(await request({ ...HEALTH, path })).toEqual({
        status: 'failed',
        failure: { kind: 'invalid_call', part: 'path' },
      });
      expect(calls).toHaveLength(0);
    },
  );

  test('a GET with a body is invalid_call body, and nothing is asked', async () => {
    const shell = vi.fn(() => ({ port: PORT, token: TOKEN }));
    installShell(shell);
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request({ ...HEALTH, body: { a: 1 } })).toEqual({
      status: 'failed',
      failure: { kind: 'invalid_call', part: 'body' },
    });
    expect(shell).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  test.each(ACCEPTED_PATHS)('the path %j is fetched', async (path) => {
    inDesktop();
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request({ ...HEALTH, path })).toEqual({ status: 'ok', value: { status: 'ok' } });
    expect(calls[0]?.url).toBe(`http://127.0.0.1:4100${path}`);
  });

  test.each<{ name: string; answer: z.ZodType }>([
    { name: 'an asynchronous refinement', answer: HEALTH.answer.refine(async () => true) },
    {
      name: 'a transform that throws',
      answer: HEALTH.answer.transform(() => {
        throw new Error('a broken transform');
      }),
    },
  ])('a schema with $name is invalid_call answer', async ({ answer }) => {
    inDesktop();
    const calls = stubFetch(() => json(200, { status: 'ok' }));

    expect(await request({ ...HEALTH, answer })).toEqual({
      status: 'failed',
      failure: { kind: 'invalid_call', part: 'answer' },
    });
    expect(calls).toHaveLength(1);
  });

  test('a body that breaks without an abort is unreachable', async () => {
    inDesktop();
    stubFetch(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError('terminated'));
        },
      });
      return new Response(body, { status: 200 });
    });

    expect(await request(HEALTH)).toEqual({ status: 'failed', failure: { kind: 'unreachable' } });
  });
});

describe('the time limit and the caller', () => {
  test.each<{ name: string; answer: FetchAnswer }>([
    { name: 'during the fetch', answer: stalled },
    { name: 'during a 2xx body', answer: (call) => stallingAnswer(call, 200) },
    { name: "during a refusal's body", answer: (call) => stallingAnswer(call, 500) },
  ])('the limit $name ends the call as timeout', async ({ answer }) => {
    inDesktop();
    const calls = stubFetch(answer);
    const call = startRequest(HEALTH);
    await settle();

    vi.advanceTimersByTime(ANSWER_DEADLINE_MS - 1);
    await settle();
    expect(call.answer()).toBeNull();

    vi.advanceTimersByTime(1);
    await settle();
    expect(call.answer()).toEqual({ status: 'failed', failure: { kind: 'timeout' } });
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a signal aborted before the call ends it as aborted, with no fetch', async () => {
    inDesktop();
    const calls = stubFetch(() => json(200, { status: 'ok' }));
    const caller = new AbortController();
    caller.abort();

    expect(await request({ ...HEALTH, signal: caller.signal })).toEqual({
      status: 'failed',
      failure: { kind: 'aborted' },
    });
    expect(calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a signal aborted during the call ends it as aborted and aborts the fetch', async () => {
    inDesktop();
    const calls = stubFetch(stalled);
    const caller = new AbortController();
    const call = startRequest({ ...HEALTH, signal: caller.signal });
    await settle();

    caller.abort();
    await settle();

    expect(call.answer()).toEqual({ status: 'failed', failure: { kind: 'aborted' } });
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  });

  test('a signal aborted before the call ends it without asking the shell', async () => {
    const shell = vi.fn(() => new Promise(() => {}));
    installShell(shell);
    const calls = stubFetch(() => json(200, { status: 'ok' }));
    const caller = new AbortController();
    caller.abort();

    const call = startRequest({ ...HEALTH, signal: caller.signal });
    await settle();

    expect(call.answer()).toEqual({ status: 'failed', failure: { kind: 'aborted' } });
    expect(shell).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  test('a signal aborted before a call whose shell fails ends it as aborted', async () => {
    installShell(() =>
      Promise.reject({ code: 'exited', detail: 'the backend exited with code 3' }),
    );
    stubFetch(() => json(200, { status: 'ok' }));
    const caller = new AbortController();
    caller.abort();

    expect(await request({ ...HEALTH, signal: caller.signal })).toEqual({
      status: 'failed',
      failure: { kind: 'aborted' },
    });
  });

  test('an abort while the shell is asked ends the call at once, and its answer fetches nothing', async () => {
    const late = Promise.withResolvers<unknown>();
    installShell(() => late.promise);
    const calls = stubFetch(() => json(200, { status: 'ok' }));
    const caller = new AbortController();
    const call = startRequest({ ...HEALTH, signal: caller.signal });
    await settle();

    caller.abort();
    await settle();
    expect(call.answer()).toEqual({ status: 'failed', failure: { kind: 'aborted' } });

    late.resolve({ port: PORT, token: TOKEN });
    await settle();
    expect(calls).toHaveLength(0);
  });

  test("the limit does not run during the shell's wait", async () => {
    const SHELL_WAIT_MS = 35_000;
    installShell(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ port: PORT, token: TOKEN });
          }, SHELL_WAIT_MS);
        }),
    );
    const calls = stubFetch(stalled);
    const call = startRequest(HEALTH);
    await settle();

    vi.advanceTimersByTime(SHELL_WAIT_MS);
    await settle();
    expect(calls).toHaveLength(1);

    vi.advanceTimersByTime(ANSWER_DEADLINE_MS - 1);
    await settle();
    expect(call.answer()).toBeNull();

    vi.advanceTimersByTime(1);
    await settle();
    expect(call.answer()).toEqual({ status: 'failed', failure: { kind: 'timeout' } });
  });

  test("an abort during the shell's wait leaves no listener on the caller's signal", async () => {
    installShell(() => new Promise(() => {}));
    stubFetch(() => json(200, { status: 'ok' }));
    const caller = new AbortController();
    startRequest({ ...HEALTH, signal: caller.signal });
    await settle();

    caller.abort();
    await settle();

    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  });

  test.each<{ name: string; answer: FetchAnswer }>([
    { name: 'an answer', answer: () => json(200, { status: 'ok' }) },
    { name: 'a refusal', answer: () => json(500, { error: { code: 'server.unexpected' } }) },
    { name: 'an unreadable answer', answer: () => new Response('<html>', { status: 200 }) },
    { name: 'a rejection', answer: () => Promise.reject(new TypeError('fetch failed')) },
  ])('leaves no timer and no listener after $name', async ({ answer }) => {
    inDesktop();
    stubFetch(answer);
    const caller = new AbortController();

    await request({ ...HEALTH, signal: caller.signal });

    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  });
});
