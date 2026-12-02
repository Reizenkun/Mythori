import { types } from 'node:util';
import { sse } from 'elysia';

/** True for a generator object, sync or async. */
export function isGenerator(value: unknown): value is AsyncGenerator<unknown> | Generator<unknown> {
  return types.isGeneratorObject(value);
}

/**
 * Passes the chunks on. An error before the first chunk is thrown on; a later one goes to onFail
 * and the stream ends. Once the first chunk is sent the answer's status is gone, and Elysia would
 * hand a later error with its whole text to console.warn. The chunks are yielded from an async
 * generator, so a Promise chunk of a sync generator is awaited, where Elysia alone would send the
 * Promise itself. The inner generator's return value is kept, since Elysia answers with it when
 * no chunk came, and so is Elysia's mark of server-sent events, which it reads on the generator.
 */
export function guardedStream(
  inner: AsyncGenerator<unknown> | Generator<unknown>,
  onFail: (error: unknown) => void,
): AsyncGenerator<unknown> {
  const wrapper = guardedChunks(inner, onFail);
  const hasEventStreamMark = 'sse' in inner && inner.sse === true;
  if (!hasEventStreamMark) {
    return wrapper;
  }
  return sse(wrapper);
}

async function* guardedChunks(
  inner: AsyncGenerator<unknown> | Generator<unknown>,
  onFail: (error: unknown) => void,
): AsyncGenerator<unknown, unknown> {
  let hasSentChunk = false;
  let isInnerOver = false;
  try {
    for (;;) {
      let step: IteratorResult<unknown, unknown>;
      let chunk: unknown;
      try {
        step = await inner.next();
        // `yield` in an async generator awaits its value: a chunk that rejects is the inner's
        // failure as a thrown error is, and must not leave the stream unguarded.
        if (step.done !== true) {
          chunk = await step.value;
        }
      } catch (error) {
        if (!hasSentChunk) {
          throw error;
        }
        onFail(error);
        return undefined;
      }
      if (step.done === true) {
        isInnerOver = true;
        // A returned Error would be sent as JSON with its message: thrown, it is answered as one.
        if (!hasSentChunk && step.value instanceof Error) {
          throw step.value;
        }
        return step.value;
      }
      hasSentChunk = true;
      yield chunk;
    }
  } finally {
    // Closed from outside, by a reader that stopped or a client that went away, or ended by a
    // chunk that rejected. Closing a generator that threw does nothing.
    if (!isInnerOver) {
      await closeInner(inner, onFail);
    }
  }
}

async function closeInner(
  inner: AsyncGenerator<unknown> | Generator<unknown>,
  onFail: (error: unknown) => void,
): Promise<void> {
  try {
    await inner.return(undefined);
  } catch (error) {
    onFail(error);
  }
}
