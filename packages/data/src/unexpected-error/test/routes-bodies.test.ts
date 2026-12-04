import { setImmediate as nextTurn } from 'node:timers/promises';
import { inspect } from 'node:util';
import { Elysia, sse } from 'elysia';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { unexpectedErrorAnswer } from '../routes.ts';
import { BODY_READ_BEFORE_TEXT } from '../tools/guarded-body.ts';
import type { JournalWrite } from '../types/unexpected-error.ts';
import { expectUnexpectedAnswer, fail, journal, MARKER, send } from './route-tools.ts';

const encoder = new TextEncoder();

function failingBeforeFirstChunk(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start: (controller) => {
      controller.error(new Error(MARKER));
    },
  });
}

function failingAfterFirstChunk(): ReadableStream<Uint8Array> {
  let reads = 0;
  return new ReadableStream({
    pull: (controller) => {
      reads += 1;
      if (reads === 1) {
        controller.enqueue(encoder.encode('first;'));
        return;
      }
      controller.error(new Error(MARKER));
    },
  });
}

function healthyBody(): ReadableStream<Uint8Array> {
  const chunks = ['one;', 'two;'];
  return new ReadableStream({
    pull: (controller) => {
      const chunk = chunks.shift();
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunk));
    },
  });
}

/** Reads the body's first chunk and lets its reader go, as a handler that skips that chunk would. */
async function takeFirstChunk(body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader();
  await reader.read();
  reader.releaseLock();
}

/** A body of chunks without end whose cancel never settles. */
function stuckOnCancel(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull: (controller) => {
      controller.enqueue(encoder.encode('chunk;'));
    },
    cancel: () => new Promise<void>(() => undefined),
  });
}

function eventsBody(): ReadableStream<string> {
  return new ReadableStream({
    start: (controller) => {
      controller.enqueue('first event');
      controller.close();
    },
  });
}

function bodyRoutes(write: JournalWrite) {
  return new Elysia()
    .use(unexpectedErrorAnswer(write))
    .get('/response-before', () => new Response(failingBeforeFirstChunk()))
    .get('/stream-before', () => failingBeforeFirstChunk())
    .get('/response-after', () => new Response(failingAfterFirstChunk()))
    .get('/stream-after', () => failingAfterFirstChunk())
    .get(
      '/response-whole',
      () => new Response(healthyBody(), { status: 202, headers: { 'x-own': 'kept' } }),
    )
    .get('/json', () => Response.json({ saved: true }, { status: 201 }))
    .get('/no-content', () => new Response(null, { status: 204 }))
    .get('/events', () => sse(eventsBody()))
    .get('/read-already', async () => {
      const response = new Response('read');
      await response.text();
      return response;
    })
    .get('/stream-read-before', async () => {
      const body = healthyBody();
      await takeFirstChunk(body);
      return body;
    })
    .get('/response-read-before', async () => {
      const response = new Response(healthyBody());
      await takeFirstChunk(response.body ?? fail('a Response over a stream has a body'));
      return response;
    })
    .get('/stream-read-before-stuck', async () => {
      const body = stuckOnCancel();
      await takeFirstChunk(body);
      return body;
    });
}

// A guard that waits on a body for good leaves the handling unsettled: the row ends at this limit
// with the reason, before vitest's own.
const ANSWER_LIMIT_MS = 1_000;

function answeredWithin<Value>(answer: Promise<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`no answer came within ${ANSWER_LIMIT_MS} ms`));
    }, ANSWER_LIMIT_MS);
    answer.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function handle(write: JournalWrite, path: string): Promise<Response> {
  return bodyRoutes(write).handle(new Request(`http://localhost${path}`));
}

/** All a reader gets of a body: its text, or all the error its read ended with shows. */
async function whatReaderGets(answer: Response): Promise<string> {
  try {
    return await answer.text();
  } catch (error) {
    return inspect(error);
  }
}

describe('unexpectedErrorAnswer: bodies', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ['a Response', '/response-before'],
    ['a returned ReadableStream', '/stream-before'],
  ])(
    '%s whose body fails before its first chunk is answered as unexpected, with one record',
    async (_name, path) => {
      const { records, write } = journal();
      expectUnexpectedAnswer(await send(bodyRoutes(write), path));
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(MARKER);
    },
  );

  test.each([
    ['a Response', '/response-after'],
    ['a returned ReadableStream', '/stream-after'],
  ])(
    '%s whose body fails after its first chunk is journaled once, and its read ends without the error',
    async (_name, path) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { records, write } = journal();
      const answer = await handle(write, path);
      expect(answer.status).toBe(200);
      expect(await whatReaderGets(answer)).not.toContain(MARKER);
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(MARKER);
    },
  );

  test.each(['/response-before', '/stream-before', '/response-after', '/stream-after'])(
    'console.warn never gets the error of a failing body: %s',
    async (path) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { write } = journal();
      await whatReaderGets(await handle(write, path));
      expect(inspect(warn.mock.calls)).not.toContain(MARKER);
    },
  );

  test('a healthy Response keeps its status, its own header and its body', async () => {
    const { records, write } = journal();
    const answer = await handle(write, '/response-whole');
    expect(answer.status).toBe(202);
    expect(answer.headers.get('x-own')).toBe('kept');
    expect(await answer.text()).toBe('one;two;');
    expect(records).toEqual([]);
  });

  test('a JSON Response keeps its status, its type and its body', async () => {
    const { records, write } = journal();
    const answer = await handle(write, '/json');
    expect(answer.status).toBe(201);
    expect(answer.headers.get('content-type')).toContain('application/json');
    expect(await answer.json()).toEqual({ saved: true });
    expect(records).toEqual([]);
  });

  test('a returned event stream is still sent as server-sent events', async () => {
    const { records, write } = journal();
    const answer = await handle(write, '/events');
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toContain('text/event-stream');
    expect(records).toEqual([]);
  });

  test('a Response without a body is left as it is', async () => {
    const { records, write } = journal();
    const answer = await handle(write, '/no-content');
    expect(answer.status).toBe(204);
    expect(await answer.text()).toBe('');
    expect(records).toEqual([]);
  });

  test('a Response whose body was read already is answered as unexpected', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(bodyRoutes(write), '/read-already'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(BODY_READ_BEFORE_TEXT);
  });

  test.each([
    ['a returned ReadableStream', '/stream-read-before'],
    ['a Response', '/response-read-before'],
  ])(
    '%s whose first chunk was read before it was returned is answered as unexpected, with one record',
    async (_name, path) => {
      const { records, write } = journal();
      expectUnexpectedAnswer(await send(bodyRoutes(write), path));
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(BODY_READ_BEFORE_TEXT);
    },
  );

  test('a returned ReadableStream read before whose cancel never settles is still answered as unexpected, with one record', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(
      await answeredWithin(send(bodyRoutes(write), '/stream-read-before-stuck')),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(BODY_READ_BEFORE_TEXT);
  });
});

// A body the guard waits on for good would hold a test until vitest's own limit, with no word.
const CANCEL_LIMIT_MS = 5_000;

function cancelledWithin(cancelled: Promise<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`the body was not cancelled within ${CANCEL_LIMIT_MS} ms`));
    }, CANCEL_LIMIT_MS);
    cancelled.then((reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });
}

describe('unexpectedErrorAnswer: a client that leaves', { timeout: 3 * CANCEL_LIMIT_MS }, () => {
  test.each([
    ['a Response', (body: ReadableStream<Uint8Array>) => new Response(body)],
    ['a returned ReadableStream', (body: ReadableStream<Uint8Array>) => body],
  ])(
    '%s whose first chunk never comes is cancelled when the request is aborted, with no record',
    async (_name, answerWith) => {
      const { records, write } = journal();
      const { promise: cancelled, resolve: cancel } = Promise.withResolvers<unknown>();
      const stalled = new ReadableStream<Uint8Array>({
        pull: () => new Promise<void>(() => undefined),
        cancel,
      });
      const app = new Elysia()
        .use(unexpectedErrorAnswer(write))
        .get('/stalled', () => answerWith(stalled));
      const client = new AbortController();
      const answered = app.handle(
        new Request('http://localhost/stalled', { signal: client.signal }),
      );
      await nextTurn();
      client.abort();
      await cancelledWithin(cancelled);
      await answered;
      expect(records).toEqual([]);
    },
  );
});

function pendingOf<Value>(value: Value): Promise<Value> {
  return Promise.resolve(value);
}

function rejectedWith(text: string): Promise<never> {
  return Promise.reject(new Error(text));
}

function* failingFrames() {
  yield failNow();
}

function failNow(): never {
  throw new Error(MARKER);
}

// Elysia awaits a handler only when its text looks asynchronous. These hold no async, no await
// and no call right after return or the arrow, so Elysia hands the hook the Promise itself.
function promiseRoutes(write: JournalWrite) {
  return new Elysia()
    .use(unexpectedErrorAnswer(write))
    .get('/promise-response', () => {
      const pending = pendingOf(new Response(failingBeforeFirstChunk()));
      return pending;
    })
    .get('/promise-stream', () => {
      const pending = pendingOf(failingBeforeFirstChunk());
      return pending;
    })
    .get('/promise-generator', () => {
      const pending = pendingOf(failingFrames());
      return pending;
    })
    .get('/promise-error', () => {
      const pending = pendingOf(new Error(MARKER));
      return pending;
    })
    .get('/promise-object', () => {
      const pending = pendingOf({ saved: true });
      return pending;
    })
    .get('/promise-rejects', () => {
      const pending = rejectedWith(MARKER);
      return pending;
    });
}

describe('unexpectedErrorAnswer: a Promise a plain function returns', () => {
  test.each([
    ['a Response whose body fails before its first chunk', '/promise-response'],
    ['a ReadableStream that fails before its first chunk', '/promise-stream'],
    ['a generator that throws before its first chunk', '/promise-generator'],
    ['an Error', '/promise-error'],
    ['nothing: it rejects', '/promise-rejects'],
  ])('of %s is answered as unexpected, with one record', async (_name, path) => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(promiseRoutes(write), path));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
  });

  test('of a plain object is answered with its JSON', async () => {
    const { records, write } = journal();
    const answer = await promiseRoutes(write).handle(
      new Request('http://localhost/promise-object'),
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ saved: true });
    expect(records).toEqual([]);
  });
});
