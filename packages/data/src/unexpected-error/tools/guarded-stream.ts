import { types } from 'node:util';

/** True for a generator object, sync or async. */
export function isGenerator(value: unknown): value is AsyncGenerator<unknown> | Generator<unknown> {
  return types.isGeneratorObject(value);
}

/**
 * Passes the chunks on. An error before the first chunk is thrown on; a later one goes to onFail
 * and the stream ends. Once the first chunk is sent the answer's status is gone, and Elysia would
 * hand a later error with its whole text to console.warn. The chunks pass through `for await`, so
 * a Promise chunk of a sync generator is awaited, where Elysia alone would send the Promise itself.
 */
export async function* guardedStream(
  inner: AsyncGenerator<unknown> | Generator<unknown>,
  onFail: (error: unknown) => void,
): AsyncGenerator<unknown> {
  let hasSentChunk = false;
  try {
    for await (const chunk of inner) {
      hasSentChunk = true;
      yield chunk;
    }
  } catch (error) {
    if (!hasSentChunk) {
      throw error;
    }
    onFail(error);
  }
}
