import { types } from 'node:util';
import { sse } from 'elysia';

type InnerStream = AsyncGenerator<unknown> | Generator<unknown>;
type Step = IteratorResult<unknown, unknown>;

/** True for a generator object, sync or async. */
export function isGenerator(value: unknown): value is AsyncGenerator<unknown> | Generator<unknown> {
  return types.isGeneratorObject(value);
}

/**
 * Reads the first chunk, then hands over a stream of it and the rest. A failure before the first
 * chunk rejects here, so the hook that awaits this answers it; a later one goes to onFail and the
 * stream ends. Once the first chunk is sent the answer's status is gone, and Elysia would hand a
 * later error with its whole text to console.warn. The chunks are awaited, so a Promise chunk of
 * a sync generator is awaited, where Elysia alone would send the Promise itself. The inner
 * generator's return value is kept, since Elysia answers with it when no chunk came, and so is
 * Elysia's mark of server-sent events, which it reads on the generator.
 */
export async function guardedStream(
  inner: InnerStream,
  onFail: (error: unknown) => void,
): Promise<AsyncGenerator<unknown>> {
  const first = await firstStep(inner, onFail);
  const wrapper = guardedChunks(inner, first, onFail);
  const hasEventStreamMark = 'sse' in inner && inner.sse === true;
  if (!hasEventStreamMark) {
    return wrapper;
  }
  return sse(wrapper);
}

async function firstStep(inner: InnerStream, onFail: (error: unknown) => void): Promise<Step> {
  let step: Step;
  try {
    step = await stepOf(inner);
  } catch (error) {
    // A sync generator whose chunk rejected is still suspended; one that threw is over already.
    await closeInner(inner, onFail);
    throw error;
  }
  // A returned Error would be sent as JSON with its message: thrown, it is answered as one.
  if (step.done === true && step.value instanceof Error) {
    throw step.value;
  }
  return step;
}

/**
 * The inner's next step with its chunk awaited: `yield` in an async generator awaits its value,
 * so a chunk that rejects is the inner's failure as a thrown error is.
 */
async function stepOf(inner: InnerStream): Promise<Step> {
  const step = await inner.next();
  if (step.done === true) {
    return step;
  }
  return { done: false, value: await step.value };
}

async function* guardedChunks(
  inner: InnerStream,
  first: Step,
  onFail: (error: unknown) => void,
): AsyncGenerator<unknown, unknown> {
  let step = first;
  let isInnerOver = false;
  try {
    while (step.done !== true) {
      yield step.value;
      try {
        step = await stepOf(inner);
      } catch (error) {
        onFail(error);
        return undefined;
      }
    }
    isInnerOver = true;
    return step.value;
  } finally {
    // Closed from outside, by a reader that stopped or a client that went away, or ended by a
    // chunk that rejected. Closing a generator that threw does nothing.
    if (!isInnerOver) {
      await closeInner(inner, onFail);
    }
  }
}

async function closeInner(inner: InnerStream, onFail: (error: unknown) => void): Promise<void> {
  try {
    await inner.return(undefined);
  } catch (error) {
    onFail(error);
  }
}
