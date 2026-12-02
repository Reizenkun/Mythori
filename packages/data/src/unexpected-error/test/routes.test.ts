import { DrizzleQueryError } from 'drizzle-orm/errors';
import { type AnyElysia, Elysia, InternalServerError, sse, status } from 'elysia';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { unexpectedErrorAnswer } from '../routes.ts';
import type { JournalWrite } from '../types/unexpected-error.ts';

// Stands for an error's text that must stay out of the answer: a query's parameter may be a
// service key's cipher.
const MARKER = 'cipher-0f9e8d7c6b5a';

const UNEXPECTED_BODY = { error: { code: 'server.unexpected' } };

const STAND_IN_BODY = { error: { code: 'request.invalid' } };

const UNREADABLE_LINE = "  (the error's text could not be read)\n";

const serviceBody = z.object({ name: z.string() });

interface Answer {
  status: number;
  contentType: string | null;
  headers: Headers;
  text: string;
}

function journal() {
  const records: string[] = [];
  const write: JournalWrite = (text) => {
    records.push(text);
  };
  return { records, write };
}

function fail(text: string): never {
  throw new Error(text);
}

// Stands for the answer to a request that fails its schema, which the app uses beside this one.
function validationStandIn() {
  return new Elysia({ name: 'validation-stand-in' }).onError({ as: 'global' }, ({ code, set }) => {
    if (code !== 'VALIDATION') {
      return;
    }
    set.status = 422;
    return STAND_IN_BODY;
  });
}

async function send(app: AnyElysia, path: string, init: RequestInit = {}): Promise<Answer> {
  const answer = await app.handle(new Request(`http://localhost${path}`, init));
  const text = await answer.text();
  const contentType = answer.headers.get('content-type');
  return { status: answer.status, contentType, headers: answer.headers, text };
}

function postJson(app: AnyElysia, path: string, body: string): Promise<Answer> {
  return send(app, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

function expectUnexpectedAnswer(answer: Answer): void {
  expect(answer.status).toBe(500);
  expect(answer.contentType).toContain('application/json');
  expect(JSON.parse(answer.text)).toEqual(UNEXPECTED_BODY);
  expect(answer.text).not.toContain(MARKER);
}

describe('unexpectedErrorAnswer: the answer and the record', () => {
  test('without it, the error text reaches the answer', async () => {
    const app = new Elysia().get('/boom', () => fail(MARKER));
    const answer = await send(app, '/boom');
    expect(answer.text).toContain(MARKER);
  });

  test.each([
    ['a thrown Error', () => fail(MARKER)],
    ['an async rejection', () => Promise.reject(new Error(MARKER))],
  ])('%s is answered with the code only and written to the journal', async (_name, handler) => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', handler);
    expectUnexpectedAnswer(await send(app, '/boom'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
    expect(records[0]).toMatch(/^backend: unexpected error at \S+ on GET \/boom\n/);
  });

  test.each([
    [
      'an error carrying the status and code of an unknown path',
      () => {
        throw Object.assign(new Error(MARKER), { status: 404, code: 'NOT_FOUND' });
      },
    ],
    [
      'an error carrying the code of a failed schema',
      () => {
        throw Object.assign(new Error(MARKER), { code: 'VALIDATION' });
      },
    ],
    [
      "Elysia's InternalServerError",
      () => {
        throw new InternalServerError(MARKER);
      },
    ],
    [
      'a thrown string',
      () => {
        throw MARKER;
      },
    ],
    [
      'a thrown object',
      () => {
        throw { text: MARKER };
      },
    ],
  ])('%s is answered with 500', async (_name, handler) => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', handler);
    expectUnexpectedAnswer(await send(app, '/boom'));
    expect(records).toHaveLength(1);
  });

  test('a failed query is answered without its SQL or parameters, and journaled without its parameters', async () => {
    const query = 'select key from services where id = $1';
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', () => {
      throw new DrizzleQueryError(query, [MARKER]);
    });
    const answer = await send(app, '/boom');
    expectUnexpectedAnswer(answer);
    expect(answer.text).not.toContain(query);
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(query);
    expect(records[0]).not.toContain(MARKER);
  });

  test('a returned Error is answered like a thrown one', async () => {
    const { records, write } = journal();
    const app = new Elysia()
      .use(unexpectedErrorAnswer(write))
      .get('/boom', () => new Error(MARKER));
    expectUnexpectedAnswer(await send(app, '/boom'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(MARKER);
  });

  test('the query string stays out of the record', async () => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', () => fail('boom'));
    expectUnexpectedAnswer(await send(app, '/boom?token=SECRET'));
    expect(records[0]).toContain(' on GET /boom\n');
    expect(records[0]).not.toContain('SECRET');
  });

  test('a header set when the request came stays on the answer', async () => {
    const { write } = journal();
    const app = new Elysia()
      .use(unexpectedErrorAnswer(write))
      .onRequest(({ set }) => {
        set.headers['x-request-mark'] = 'kept';
      })
      .get('/boom', () => fail(MARKER));
    const answer = await send(app, '/boom');
    expectUnexpectedAnswer(answer);
    expect(answer.headers.get('x-request-mark')).toBe('kept');
  });

  test('is sent as JSON when the route set another content type', async () => {
    const { write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', ({ set }) => {
      set.headers['content-type'] = 'text/plain';
      fail(MARKER);
    });
    expectUnexpectedAnswer(await send(app, '/boom'));
  });

  test('is sent as JSON when a hook on the request set another content type', async () => {
    const { write } = journal();
    const app = new Elysia()
      .use(unexpectedErrorAnswer(write))
      .onRequest(({ set }) => {
        set.headers['content-type'] = 'text/html';
        fail(MARKER);
      })
      .get('/ok', () => 'ok');
    expectUnexpectedAnswer(await send(app, '/ok'));
  });

  test('an error whose message cannot be read gets the answer and the fixed record', async () => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/boom', () => {
      const error = new Error();
      Object.defineProperty(error, 'message', { get: () => fail('unreadable') });
      throw error;
    });
    expectUnexpectedAnswer(await send(app, '/boom'));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(/^backend: unexpected error at \S+ on GET \/boom\n/);
    expect(records[0]?.endsWith(UNREADABLE_LINE)).toBe(true);
  });

  test('a journal that cannot be written still lets the answer go', async () => {
    const app = new Elysia()
      .use(unexpectedErrorAnswer(() => fail('the journal is gone')))
      .get('/boom', () => fail(MARKER));
    expectUnexpectedAnswer(await send(app, '/boom'));
  });

  test('the answer used twice in one app writes one record for one error', async () => {
    const { records, write } = journal();
    const app = new Elysia()
      .use(unexpectedErrorAnswer(write))
      .use(unexpectedErrorAnswer(write))
      .get('/boom', () => fail(MARKER));
    expectUnexpectedAnswer(await send(app, '/boom'));
    expect(records).toHaveLength(1);
  });
});

describe('unexpectedErrorAnswer: where an error is thrown', () => {
  test('in a hook on the request', async () => {
    const { records, write } = journal();
    const app = new Elysia()
      .use(unexpectedErrorAnswer(write))
      .onRequest(() => fail(MARKER))
      .get('/ok', () => 'ok');
    expectUnexpectedAnswer(await send(app, '/ok'));
    expect(records).toHaveLength(1);
  });

  test.each([
    ['before the handler', { beforeHandle: () => fail(MARKER) }],
    ['after the handler', { afterHandle: () => fail(MARKER) }],
  ])('in a hook %s', async (_name, hooks) => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/ok', () => 'ok', hooks);
    expectUnexpectedAnswer(await send(app, '/ok'));
    expect(records).toHaveLength(1);
  });

  test('in an async generator before its first frame', async () => {
    const { records, write } = journal();
    const app = new Elysia().use(unexpectedErrorAnswer(write)).get('/stream', async function* () {
      yield fail(MARKER);
    });
    expectUnexpectedAnswer(await send(app, '/stream'));
    expect(records).toHaveLength(1);
  });
});

describe('unexpectedErrorAnswer: what Elysia answers itself is passed on', () => {
  function servedApp(write: JournalWrite) {
    return new Elysia()
      .use(unexpectedErrorAnswer(write))
      .get('/teapot', () => {
        throw status(418, 'teapot');
      })
      .get('/conflict', () => status(409, { isTaken: true }))
      .post('/services', ({ body }) => body, { body: serviceBody });
  }

  test.each([
    ['an unknown path', '/nowhere', undefined, 404],
    ['a thrown status', '/teapot', undefined, 418],
    ['a body that fails its schema', '/services', '{"name":1}', 422],
    ['a body that is not JSON', '/services', '{', 400],
  ])('%s', async (_name, path, body, expectedStatus) => {
    const { records, write } = journal();
    const app = servedApp(write);
    const answer = body === undefined ? await send(app, path) : await postJson(app, path, body);
    expect(answer.status).toBe(expectedStatus);
    expect(records).toEqual([]);
  });

  test('a returned status keeps its body', async () => {
    const { records, write } = journal();
    const answer = await send(servedApp(write), '/conflict');
    expect(answer.status).toBe(409);
    expect(JSON.parse(answer.text)).toEqual({ isTaken: true });
    expect(records).toEqual([]);
  });
});

describe('unexpectedErrorAnswer: with other hooks and plugins', () => {
  test('covers a plugin used after it, and not a route added before it', async () => {
    const { records, write } = journal();
    const plugin = new Elysia().get('/plugin/boom', () => fail(MARKER));
    const app = new Elysia()
      .get('/before', () => fail(MARKER))
      .use(unexpectedErrorAnswer(write))
      .use(plugin);
    expectUnexpectedAnswer(await send(app, '/plugin/boom'));
    expect(records).toHaveLength(1);
    const before = await send(app, '/before');
    expect(before.text).toContain(MARKER);
    expect(records).toHaveLength(1);
  });

  test("leaves a plugin's own answer to an unreadable body, and answers its plain error", async () => {
    const { records, write } = journal();
    const ownAnswer = { error: { code: 'plugin.parse' } };
    const plugin = new Elysia()
      .onError(({ code, set }) => {
        if (code !== 'PARSE') {
          return;
        }
        set.status = 400;
        return ownAnswer;
      })
      .post('/plugin/echo', ({ body }) => body)
      .get('/plugin/boom', () => fail(MARKER));
    const app = new Elysia().use(unexpectedErrorAnswer(write)).use(plugin);
    const parse = await postJson(app, '/plugin/echo', '{');
    expect(parse.status).toBe(400);
    expect(JSON.parse(parse.text)).toEqual(ownAnswer);
    expectUnexpectedAnswer(await send(app, '/plugin/boom'));
    expect(records).toHaveLength(1);
  });

  test.each([
    [
      'before',
      (write: JournalWrite) =>
        new Elysia()
          .use(validationStandIn())
          .use(unexpectedErrorAnswer(write))
          .post('/services', ({ body }) => body, { body: serviceBody }),
    ],
    [
      'after',
      (write: JournalWrite) =>
        new Elysia()
          .use(unexpectedErrorAnswer(write))
          .use(validationStandIn())
          .post('/services', ({ body }) => body, { body: serviceBody }),
    ],
  ])('leaves a failed schema to a global hook used %s it', async (_name, served) => {
    const { records, write } = journal();
    const invalid = await postJson(served(write), '/services', '{"name":1}');
    expect(invalid.status).toBe(422);
    expect(JSON.parse(invalid.text)).toEqual(STAND_IN_BODY);
    expect(records).toEqual([]);
  });
});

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
    );
  }

  async function* asyncLetters() {
    yield 'a';
    yield 'b';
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
