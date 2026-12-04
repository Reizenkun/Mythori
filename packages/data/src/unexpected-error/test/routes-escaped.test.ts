import { DrizzleQueryError } from 'drizzle-orm/errors';
import { Elysia, sse, status } from 'elysia';
import { describe, expect, test } from 'vitest';
import { unexpectedErrorAnswer, unexpectedErrorResponse } from '../routes.ts';
import { ThrownNullish } from '../tools/thrown-nullish.ts';
import type { JournalWrite } from '../types/unexpected-error.ts';
import { answerOf, expectUnexpectedAnswer, fail, journal, MARKER, send } from './route-tools.ts';

const HEADER = /^backend: unexpected error at \S+ on GET \/boom\n/;

const UNREADABLE_LINE = "  (the error's text could not be read)\n";

function requestTo(path: string, init: RequestInit = {}): Request {
  return new Request(`http://localhost${path}`, init);
}

describe('unexpectedErrorResponse', () => {
  test('an Error is answered with the code only, and journaled once with its method, path and text', async () => {
    const { records, write } = journal();
    const request = requestTo('/api/services', { method: 'POST' });
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, request, new Error(MARKER))),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(/^backend: unexpected error at \S+ on POST \/api\/services\n/);
    expect(records[0]).toContain(MARKER);
  });

  test('the query string stays out of the record', async () => {
    const { records, write } = journal();
    const request = requestTo('/boom?token=SECRET');
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, request, new Error('boom'))),
    );
    expect(records[0]).toContain(' on GET /boom\n');
    expect(records[0]).not.toContain('SECRET');
  });

  // The route form that hands the listener a raw null: an iterator a plain function returns,
  // which throws null before its first chunk. Elysia turns a null that a route or a hook throws
  // into a TypeError of its own; the hook of unexpected errors hands on a null its own work fails
  // with as a ThrownNullish.
  test('a thrown null is journaled as its kind', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, requestTo('/boom'), null)),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(HEADER);
    expect(records[0]).toContain('\n  a thrown null\n');
  });

  test('the stand-in for a null the hook failed with is journaled as the null', async () => {
    const { records, write } = journal();
    const error = new ThrownNullish(null);
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, requestTo('/boom'), error)),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(HEADER);
    expect(records[0]).toContain('\n  a thrown null\n');
  });

  test('a thrown status of Elysia is still answered with 500', async () => {
    const { records, write } = journal();
    const error = status(418, 'teapot');
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, requestTo('/boom'), error)),
    );
    expect(records).toHaveLength(1);
  });

  test('a failed query is answered without its SQL, and journaled without its parameters', async () => {
    const query = 'select key from services where id = $1';
    const { records, write } = journal();
    const error = new DrizzleQueryError(query, [MARKER]);
    const answer = await answerOf(unexpectedErrorResponse(write, requestTo('/boom'), error));
    expectUnexpectedAnswer(answer);
    expect(answer.text).not.toContain(query);
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(query);
    expect(records[0]).not.toContain(MARKER);
  });

  test('a request whose address cannot be read is still answered, and journaled without a path', async () => {
    const { records, write } = journal();
    const request = requestTo('/boom');
    Object.defineProperty(request, 'url', { value: 'not an address' });
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, request, new Error(MARKER))),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(/^backend: unexpected error at \S+ on GET \(address not read\)\n/);
  });

  test('a journal that cannot be written still lets the answer go', async () => {
    const write = () => fail('the journal is gone');
    const answer = unexpectedErrorResponse(write, requestTo('/boom'), new Error(MARKER));
    expectUnexpectedAnswer(await answerOf(answer));
  });

  test('an error whose message cannot be read gets the answer and the fixed record', async () => {
    const { records, write } = journal();
    const error = new Error();
    Object.defineProperty(error, 'message', { get: () => fail('unreadable') });
    expectUnexpectedAnswer(
      await answerOf(unexpectedErrorResponse(write, requestTo('/boom'), error)),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(HEADER);
    expect(records[0]?.endsWith(UNREADABLE_LINE)).toBe(true);
  });
});

function throwNull(): never {
  throw null;
}

/** A body whose first read fails with the value given. */
function failingWith(failure: unknown): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start: (controller) => {
      controller.error(failure);
    },
  });
}

function* syncNullFrames() {
  yield throwNull();
}

async function* asyncNullFrames() {
  yield throwNull();
}

function rejectedWith(failure: null | undefined): Promise<never> {
  return Promise.reject(failure);
}

// The promise routes hold no async, no await and no call right after return or the arrow, so
// Elysia hands the hook the Promise itself.
function nullishRoutes(write: JournalWrite) {
  return new Elysia()
    .use(unexpectedErrorAnswer(write))
    .get('/response', () => new Response(failingWith(null)))
    .get('/stream', () => failingWith(null))
    .get('/sync-generator', function* () {
      yield throwNull();
    })
    .get('/async-generator', async function* () {
      yield throwNull();
    })
    .get('/plain-generator', () => syncNullFrames())
    .get('/events', () => sse(asyncNullFrames()))
    .get('/promise-null', () => {
      const pending = rejectedWith(null);
      return pending;
    })
    .get('/promise-undefined', () => {
      const pending = rejectedWith(undefined);
      return pending;
    })
    .get('/stream-error', () => failingWith(new Error(MARKER)));
}

describe('unexpectedErrorAnswer: a null or undefined the hook fails with', () => {
  test.each([
    ['a Response whose body fails with null before its first chunk', '/response', 'null'],
    ['a returned ReadableStream that fails with null before its first chunk', '/stream', 'null'],
    ['a sync generator throwing null before its first chunk', '/sync-generator', 'null'],
    ['an async generator throwing null before its first chunk', '/async-generator', 'null'],
    ['a plain function returning a generator that throws null first', '/plain-generator', 'null'],
    ['server-sent events of a generator that throws null first', '/events', 'null'],
    ['a stored Promise that rejects with null', '/promise-null', 'null'],
    ['a stored Promise that rejects with undefined', '/promise-undefined', 'undefined'],
  ])('%s is answered as unexpected, and journaled as itself once', async (_name, path, kind) => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(nullishRoutes(write), path));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(`\n  a thrown ${kind}\n`);
  });

  test('an Error a guard fails with is journaled as before', async () => {
    const { records, write } = journal();
    expectUnexpectedAnswer(await send(nullishRoutes(write), '/stream-error'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain(`\n  Error: ${MARKER}\n`);
  });
});
