import { Readable } from 'node:stream';
import type { ReadableStreamReadResult } from 'node:stream/web';
import { sse } from 'elysia';

/**
 * What a guarded body breaks off with: the body's own error goes to the journal, never down the
 * stream.
 */
export const BODY_FAILED_TEXT = "the answer's body failed; the journal holds why";

/**
 * What the guard rejects with for a body some code read, or cancelled, before the route returned
 * it.
 */
export const BODY_READ_BEFORE_TEXT = "the answer's body was read before it was returned";

type CancelBody = (reason: unknown) => Promise<void>;

/**
 * Reads the body's first chunk, then hands over a stream of it and the rest. A failure before the
 * first chunk rejects here, so the hook that awaits this answers it as an unexpected error. Once
 * the first chunk is sent the answer's status is gone: a later failure goes to onFail, and the
 * stream breaks off with a fixed text. On the server that breaks the connection, and the client
 * never sees the text; Elysia's own stream handler would give the body's error, whole, to
 * console.warn. A client that leaves before the first chunk, which `leave` tells, cancels the
 * body and gets an empty stream: no failure. After the first chunk the server cancels the stream
 * it was handed. The body is read once for each chunk the reader asks for, never ahead of it. A
 * body with Elysia's mark of server-sent events, sse(), hands over a stream with the same mark,
 * the empty one too. A body some code read from, or cancelled, before it came here is refused
 * with a fixed text and never read: the rest of it is no whole answer. Its cancel is started, not
 * awaited, unless a reader still holds it.
 */
export async function guardedBody<Chunk>(
  body: ReadableStream<Chunk>,
  onFail: (error: unknown) => void,
  leave: AbortSignal,
): Promise<ReadableStream<Chunk>> {
  // A body read before is refused at once: a locked one with no cancel, since its reader is not the
  // guard's to cancel; another once its cancel is started, not awaited. A body locked and not read
  // throws at getReader, which rejects like a failed first read. Any other body is read.
  const isReadBefore = wasReadBefore(body);
  if (isReadBefore && body.locked) {
    throw new Error(BODY_READ_BEFORE_TEXT);
  }
  const reader = body.getReader();
  const cancelBody: CancelBody = async (reason) => {
    try {
      await reader.cancel(reason);
    } catch (error) {
      onFail(error);
    }
  };
  if (isReadBefore) {
    const refusal = new Error(BODY_READ_BEFORE_TEXT);
    // Started, never awaited: a source whose cancel never settles would hold the request for
    // good. A cancel that fails still goes to onFail.
    void cancelBody(refusal);
    throw refusal;
  }
  const first = await firstRead(reader, leave, cancelBody);
  if (first.done) {
    const empty = new ReadableStream<Chunk>({
      start: (controller) => {
        controller.close();
      },
    });
    return markedLike(body, empty);
  }
  return markedLike(body, restOf(reader, first.value, onFail, cancelBody));
}

/** True for a body some code read from, or cancelled, before it came here. */
function wasReadBefore(body: ReadableStream<unknown>): boolean {
  // At run time the function takes a web stream too, as Node documents it; the installed Node
  // types name only Node's own streams.
  const isDisturbed = Readable.isDisturbed as (
    stream: Readable | ReadableStream<unknown>,
  ) => boolean;
  return isDisturbed(body);
}

/**
 * The stream handed over, with Elysia's mark of server-sent events when the body had it: Elysia
 * reads the mark on the stream it is handed, and sends a stream without it as plain text.
 */
function markedLike<Chunk>(
  body: ReadableStream<Chunk>,
  stream: ReadableStream<Chunk>,
): ReadableStream<Chunk> {
  if (!('sse' in body) || body.sse !== true) {
    return stream;
  }
  // sse() marks a ReadableStream and returns that same stream; its type speaks of the events.
  return sse(stream) as ReadableStream<Chunk>;
}

/**
 * The body's first read. A client that leaves before it comes cancels the body, and the read
 * counts as the end: whatever it gives afterwards is dropped. A read that fails while the client
 * is there cancels the body and rejects with the body's error.
 */
async function firstRead<Chunk>(
  reader: ReadableStreamDefaultReader<Chunk>,
  leave: AbortSignal,
  cancelBody: CancelBody,
): Promise<ReadableStreamReadResult<Chunk>> {
  // The body's cancel is started, never awaited, once the client has left: a source whose cancel
  // never settles would hold the request for good. A cancel that fails still goes to onFail.
  if (leave.aborted) {
    void cancelBody(leave.reason);
    return { done: true, value: undefined };
  }
  // Set by the listener when the client leaves while the read is pending.
  const departure = { hasLeft: false };
  const onLeave = (): void => {
    departure.hasLeft = true;
    void cancelBody(leave.reason);
  };
  leave.addEventListener('abort', onLeave, { once: true });
  let outcome: { read: ReadableStreamReadResult<Chunk> } | { error: unknown };
  try {
    outcome = { read: await reader.read() };
  } catch (error) {
    outcome = { error };
  } finally {
    leave.removeEventListener('abort', onLeave);
  }
  if (departure.hasLeft) {
    return { done: true, value: undefined };
  }
  if ('error' in outcome) {
    await cancelFailed(reader, outcome.error);
    throw outcome.error;
  }
  return outcome.read;
}

/** The first chunk, then the body's later chunks, one read for each pull. */
function restOf<Chunk>(
  reader: ReadableStreamDefaultReader<Chunk>,
  firstChunk: Chunk,
  onFail: (error: unknown) => void,
  cancelBody: CancelBody,
): ReadableStream<Chunk> {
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
        await cancelBody(reason);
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
