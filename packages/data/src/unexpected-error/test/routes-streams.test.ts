import { DrizzleQueryError } from 'drizzle-orm/errors';
import { type AnyElysia, Elysia, sse, status } from 'elysia';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { unexpectedErrorAnswer } from '../routes.ts';
import type { JournalWrite } from '../types/unexpected-error.ts';
import { expectUnexpectedAnswer, fail, journal, MARKER, send } from './route-tools.ts';

describe('unexpectedErrorAnswer: streams', () => {
  const QUERY = 'select key from services where id = $1';

  // A stream that never ends would hold a test until vitest's own timeout, with no word on why.
  const WAIT_LIMIT_MS = 1_000;
  const POLL_MS = 10;

  interface StreamAnswer {
    status: number;
    contentType: string | null;
    text: string;
  }

  function streamRoutes() {
    return (
      new Elysia()
        .get('/async', async function* () {
          yield 'a';
          yield 'b';
        })
        .get('/sync', function* () {
          yield 'a';
          yield 'b';
        })
        .get(
          '/events',
          async function* ({ query }) {
            yield sse({ event: 'first', data: query.name });
            yield sse({ event: 'second', data: { n: 2 } });
          },
          { query: z.object({ name: z.string() }) },
        )
        .get('/async-late', async function* () {
          yield 'a';
          fail(MARKER);
        })
        .get('/sync-late', function* () {
          yield 'a';
          fail(MARKER);
        })
        .get('/sync-early', function* () {
          yield fail(MARKER);
        })
        .get('/query-late', async function* () {
          yield 'a';
          throw new DrizzleQueryError(QUERY, [MARKER]);
        })
        .get('/sync-rejects-late', function* () {
          yield 'a';
          yield Promise.reject(new Error(MARKER));
        })
        // A generator that yields nothing and answers with its return value.
        .get('/denied', async function* () {
          yield* [];
          return status(403, { code: 'denied' });
        })
        .get('/sync-answer', function* () {
          yield* [];
          return 'answer';
        })
        .get('/returns-error', async function* () {
          yield* [];
          return new Error(MARKER);
        })
        .get('/sse-async', () => sse(asyncLetters()))
        .get('/sse-sync', () => sse(syncLetters()))
        // Plain functions that hand over a generator failing when its first chunk is read.
        .get('/sse-async-early', () => sse(asyncFailingAtOnce()))
        .get('/sse-sync-early', () => sse(syncFailingAtOnce()))
        .get('/async-object-early', () => asyncFailingAtOnce())
        .get('/sync-object-early', () => syncFailingAtOnce())
        .get('/sync-object-rejects', () => syncRejectingAtOnce())
    );
  }

  async function* asyncLetters() {
    yield 'a';
    yield 'b';
  }

  async function* asyncFailingAtOnce() {
    yield fail(MARKER);
  }

  function* syncFailingAtOnce() {
    yield fail(MARKER);
  }

  function* syncRejectingAtOnce() {
    yield Promise.reject(new Error(MARKER));
  }

  function* syncLetters() {
    yield 'a';
    yield 'b';
  }

  function guardedApp(write: JournalWrite) {
    return new Elysia().use(unexpectedErrorAnswer(write)).use(streamRoutes());
  }

  async function withinLimit<T>(work: Promise<T>, failure: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(failure)), WAIT_LIMIT_MS);
    });
    try {
      return await Promise.race([work, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitUntil(isDone: () => boolean, failure: string): Promise<void> {
    const deadline = Date.now() + WAIT_LIMIT_MS;
    while (!isDone()) {
      if (Date.now() > deadline) {
        throw new Error(failure);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  function readerOf(answer: Response) {
    if (answer.body === null) {
      throw new Error('the answer has no body');
    }
    return answer.body.getReader();
  }

  async function readAnswer(app: AnyElysia, path: string): Promise<StreamAnswer> {
    const answer = await app.handle(new Request(`http://localhost${path}`));
    const reader = readerOf(answer);
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const read = await withinLimit(reader.read(), 'the body did not end within 1,000 ms');
      if (read.done) {
        break;
      }
      // Through app.handle Elysia's stream gives strings, not bytes.
      const chunk: unknown = read.value;
      text += typeof chunk === 'string' ? chunk : decoder.decode(chunk as Uint8Array);
    }
    return { status: answer.status, contentType: answer.headers.get('content-type'), text };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ['an async generator', '/async', 'ab'],
    ['a sync generator', '/sync', 'ab'],
    ['server-sent events with a query schema', '/events?name=first', 'data: first'],
  ])('%s gives the same answer with and without it', async (_name, path, expectedText) => {
    const { records, write } = journal();
    const bare = await readAnswer(new Elysia().use(streamRoutes()), path);
    const guarded = await readAnswer(guardedApp(write), path);
    expect(bare.text).toContain(expectedText);
    expect(guarded).toEqual(bare);
    expect(records).toEqual([]);
  });

  test.each([
    ['a status returned before any chunk', '/denied', 403, '{"code":"denied"}'],
    ['a string returned by a sync generator', '/sync-answer', 200, 'answer'],
    ['server-sent events of an async generator', '/sse-async', 200, 'data: a'],
    ['server-sent events of a sync generator', '/sse-sync', 200, 'data: a'],
  ])('%s gives the same answer with and without it', async (_name, path, expectedStatus, text) => {
    const { records, write } = journal();
    const bare = await readAnswer(new Elysia().use(streamRoutes()), path);
    const guarded = await readAnswer(guardedApp(write), path);
    expect(bare.status).toBe(expectedStatus);
    expect(bare.text).toContain(text);
    expect(guarded).toEqual(bare);
    expect(records).toEqual([]);
  });

  const FAILING_AT_ONCE = [
    ['server-sent events of an async generator', '/sse-async-early'],
    ['server-sent events of a sync generator', '/sse-sync-early'],
    ['an async generator', '/async-object-early'],
    ['a sync generator', '/sync-object-early'],
  ];

  test.each(FAILING_AT_ONCE)(
    'without it, a route returning %s that fails before its first chunk makes the handling reject',
    async (_name, path) => {
      const app = new Elysia().use(streamRoutes());
      await expect(app.handle(new Request(`http://localhost${path}`))).rejects.toThrow(MARKER);
    },
  );

  test.each([
    ...FAILING_AT_ONCE,
    ['a sync generator whose first chunk rejects', '/sync-object-rejects'],
  ])(
    'a route returning %s that fails before its first chunk is answered with 500',
    async (_name, path) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { records, write } = journal();
      expectUnexpectedAnswer(await send(guardedApp(write), path));
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(MARKER);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  test('an Error returned before any chunk is answered like a thrown one', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(guardedApp(write), '/returns-error'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
  });

  test('without it, a stream that fails after its first chunk hands the error to console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const answer = await readAnswer(new Elysia().use(streamRoutes()), '/async-late');
    expect(answer.text).toBe('a');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ message: MARKER }));
  });

  test.each([
    ['an async generator', '/async-late'],
    ['a sync generator', '/sync-late'],
    ['a sync generator whose chunk rejects', '/sync-rejects-late'],
  ])(
    '%s failing after its first chunk ends the stream and is journaled once',
    async (_name, path) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { records, write } = journal();
      const answer = await readAnswer(guardedApp(write), path);
      expect(answer.status).toBe(200);
      expect(answer.text).toBe('a');
      expect(records).toHaveLength(1);
      expect(records[0]).toContain(MARKER);
      expect(records[0]).toContain(` on GET ${path}\n`);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  test('a query failing after the first chunk is journaled without its parameters', async () => {
    const { records, write } = journal();
    const answer = await readAnswer(guardedApp(write), '/query-late');
    expect(answer.text).toBe('a');
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(QUERY);
    expect(records[0]).not.toContain(MARKER);
  });

  test('without it, a sync generator failing before its first chunk makes the handling reject', async () => {
    const app = new Elysia().use(streamRoutes());
    await expect(app.handle(new Request('http://localhost/sync-early'))).rejects.toThrow(MARKER);
  });

  test('a sync generator failing before its first chunk is answered with 500', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(guardedApp(write), '/sync-early'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
  });

  test('a client that goes away still ends the inner generator', async () => {
    let hasFinished = false;
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/endless', async function* () {
      try {
        for (let n = 0; ; n += 1) {
          yield `${n}`;
        }
      } finally {
        hasFinished = true;
      }
    });
    const controller = new AbortController();
    const request = new Request('http://localhost/endless', { signal: controller.signal });
    const reader = readerOf(await app.handle(request));
    await withinLimit(reader.read(), 'the first chunk did not come within 1,000 ms');
    controller.abort();
    await waitUntil(() => hasFinished, 'the inner generator did not finish within 1,000 ms');
    expect(records).toEqual([]);
  });
});
