import type { ReadableStreamReadResult } from 'node:stream/web';

/**
 * What a guarded body breaks off with: the body's own error goes to the journal, never down the
 * stream.
 */
export const BODY_FAILED_TEXT = "the answer's body failed; the journal holds why";

/**
 * Reads the body's first chunk, then hands over a stream of it and the rest. A failure before the
 * first chunk rejects here, so the hook that awaits this answers it as an unexpected error. Once
 * the first chunk is sent the answer's status is gone: a later failure goes to onFail, and the
 * stream breaks off with a fixed text, since the server or Elysia would hand the body's own error,
 * with its whole text, to the connection or to console.warn. The body is read once for each chunk
 * the reader asks for, never ahead of it.
 */
export async function guardedBody<Chunk>(
  body: ReadableStream<Chunk>,
  onFail: (error: unknown) => void,
): Promise<ReadableStream<Chunk>> {
  // A body that is locked or read already throws here, which rejects like a failed first read.
  const reader = body.getReader();
  let first: ReadableStreamReadResult<Chunk>;
  try {
    first = await reader.read();
  } catch (error) {
    await cancelFailed(reader, error);
    throw error;
  }
  if (first.done) {
    return new ReadableStream<Chunk>({
      start: (controller) => {
        controller.close();
      },
    });
  }
  const firstChunk = first.value;
  let isCancelled = false;
  return new ReadableStream<Chunk>(
    {
      start: (controller) => {
        controller.enqueue(firstChunk);
      },
      pull: async (controller) => {
        let step: ReadableStreamReadResult<Chunk>;
        try {
          step = await reader.read();
        } catch (error) {
          // A reader that left while this read was pending is not a failure of the body.
          if (!isCancelled) {
            onFail(error);
            controller.error(new Error(BODY_FAILED_TEXT));
          }
          return;
        }
        // After a cancel the stream is closed: a read that comes back late is dropped.
        if (isCancelled) {
          return;
        }
        if (step.done) {
          controller.close();
          return;
        }
        controller.enqueue(step.value);
      },
      cancel: async (reason) => {
        isCancelled = true;
        try {
          await reader.cancel(reason);
        } catch (error) {
          onFail(error);
        }
      },
    },
    // No chunk is read ahead of the reader: a pull comes only for a read it asked for.
    { highWaterMark: 0 },
  );
}

async function cancelFailed<Chunk>(
  reader: ReadableStreamDefaultReader<Chunk>,
  error: unknown,
): Promise<void> {
  try {
    await reader.cancel(error);
  } catch {
    // A failed body rejects its cancel with the error it failed with, which the caller rethrows.
  }
}
