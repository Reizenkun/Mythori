import { Elysia, sse } from 'elysia';
import { describe, expect, test } from 'vitest';
import { unexpectedErrorAnswer } from '../routes.ts';
import type { JournalWrite } from '../types/unexpected-error.ts';
import { expectUnexpectedAnswer, journal, MARKER, send } from './route-tools.ts';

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
