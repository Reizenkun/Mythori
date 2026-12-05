import { sse } from 'elysia';
import { describe, expect, test, vi } from 'vitest';
import { guardedStream, isGenerator } from '../../tools/guarded-stream.ts';

const MARKER = 'cipher-0f9e8d7c6b5a';

function fail(text: string): never {
  throw new Error(text);
}

async function collect(stream: AsyncGenerator<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

function* syncChunks() {
  yield 'a';
  yield 'b';
}

async function* asyncChunks() {
  yield 'a';
  yield 'b';
}

describe('isGenerator', () => {
  test.each([
    ['a sync generator', syncChunks()],
    ['an async generator', asyncChunks()],
  ])('is true for %s', (_name, value) => {
    expect(isGenerator(value)).toBe(true);
  });

  test.each([
    ['an array', ['a', 'b']],
    ['an iterable that is not a generator', new Set(['a'])],
    ['an iterator that is not a generator', ['a'].values()],
    [
      'an object that calls itself a generator',
      { [Symbol.toStringTag]: 'Generator', next: () => 1 },
    ],
    ['a promise', Promise.resolve('a')],
    ['a string', 'a'],
    ['null', null],
  ])('is false for %s', (_name, value) => {
    expect(isGenerator(value)).toBe(false);
  });
});

describe('guardedStream: before it is handed over', () => {
  test.each([
    [
      'a sync generator',
      function* () {
        yield fail(MARKER);
      },
    ],
    [
      'an async generator',
      async function* () {
        yield fail(MARKER);
      },
    ],
  ])('rejects with the error of %s that throws before its first chunk', async (_name, failing) => {
    const onFail = vi.fn();
    await expect(guardedStream(failing(), onFail)).rejects.toThrow(MARKER);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('rejects with the error of a first chunk that rejects, and closes the inner', async () => {
    let hasFinished = false;
    function* rejecting() {
      try {
        yield Promise.reject(new Error(MARKER));
      } finally {
        hasFinished = true;
      }
    }
    const onFail = vi.fn();
    await expect(guardedStream(rejecting(), onFail)).rejects.toThrow(MARKER);
    expect(hasFinished).toBe(true);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('rejects with the error of a first chunk that rejects, and sends a cleanup error to onFail', async () => {
    function* rejecting() {
      try {
        yield Promise.reject(new Error(MARKER));
      } finally {
        fail('cleanup failed');
      }
    }
    const onFail = vi.fn();
    await expect(guardedStream(rejecting(), onFail)).rejects.toThrow(MARKER);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: 'cleanup failed' }));
  });

  test('rejects with an Error the inner returns before any chunk', async () => {
    async function* returning() {
      yield* [];
      return new Error(MARKER);
    }
    await expect(guardedStream(returning(), vi.fn())).rejects.toThrow(MARKER);
  });

  test.each([
    [
      'a sync generator',
      function* () {
        yield* [];
        return 'answer';
      },
    ],
    [
      'an async generator',
      async function* () {
        yield* [];
        return 'answer';
      },
    ],
  ])('keeps the return value of %s that ends before any chunk', async (_name, answering) => {
    const stream = await guardedStream(answering(), vi.fn());
    expect(await stream.next()).toEqual({ value: 'answer', done: true });
  });

  test('reads the first chunk before it resolves', async () => {
    let hasReadFirstChunk = false;
    async function* reading() {
      hasReadFirstChunk = true;
      yield 'a';
    }
    await guardedStream(reading(), vi.fn());
    expect(hasReadFirstChunk).toBe(true);
  });

  test.each([
    ['marked', sse(asyncChunks()), true],
    ['not marked', asyncChunks(), false],
  ])(
    'passes the mark of server-sent events on when the inner is %s',
    async (_name, inner, isMarked) => {
      const stream = await guardedStream(inner, vi.fn());
      const hasMark = 'sse' in stream && stream.sse === true;
      expect(hasMark).toBe(isMarked);
    },
  );
});

describe('guardedStream: once handed over', () => {
  test.each([
    ['a sync generator', syncChunks],
    ['an async generator', asyncChunks],
  ])('passes the first chunk of %s and the rest on, in order', async (_name, chunks) => {
    const onFail = vi.fn();
    expect(await collect(await guardedStream(chunks(), onFail))).toEqual(['a', 'b']);
    expect(onFail).not.toHaveBeenCalled();
  });

  test.each([
    [
      'a sync generator',
      function* () {
        yield 'a';
        fail(MARKER);
      },
    ],
    [
      'an async generator',
      async function* () {
        yield 'a';
        fail(MARKER);
      },
    ],
  ])('sends a later error of %s to onFail once and ends', async (_name, failing) => {
    const onFail = vi.fn();
    expect(await collect(await guardedStream(failing(), onFail))).toEqual(['a']);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: MARKER }));
  });

  test('ends the inner generator when its reader stops early', async () => {
    let hasFinished = false;
    async function* endless() {
      try {
        for (let n = 0; ; n += 1) {
          yield n;
        }
      } finally {
        hasFinished = true;
      }
    }
    const onFail = vi.fn();
    const stream = await guardedStream(endless(), onFail);
    expect(await stream.next()).toEqual({ value: 0, done: false });
    expect(await stream.return(undefined)).toEqual({ value: undefined, done: true });
    expect(hasFinished).toBe(true);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('sends a chunk that rejects after the first chunk to onFail once and ends', async () => {
    function* rejecting() {
      yield 'a';
      yield Promise.reject(new Error(MARKER));
    }
    const onFail = vi.fn();
    expect(await collect(await guardedStream(rejecting(), onFail))).toEqual(['a']);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: MARKER }));
  });

  test('sends an error of the inner cleanup to onFail when its reader stops early', async () => {
    async function* failingCleanup() {
      try {
        yield 'a';
        yield 'b';
      } finally {
        fail(MARKER);
      }
    }
    const onFail = vi.fn();
    const stream = await guardedStream(failingCleanup(), onFail);
    expect(await stream.next()).toEqual({ value: 'a', done: false });
    await expect(stream.return(undefined)).resolves.toEqual({ value: undefined, done: true });
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ message: MARKER }));
  });
});
