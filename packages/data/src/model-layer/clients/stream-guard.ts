import {
  bodyStart,
  NO_STREAM_BODY_MAX_BYTES,
  noStreamAnswer,
  STREAM_START_MAX_BYTES,
} from '../tools/no-stream-answer.ts';
import type { BodyStart } from '../types/no-stream-answer.ts';

type Signal = AbortSignal | null | undefined;
type Reader = ReadableStreamDefaultReader<Uint8Array>;

/** A body as far as the guard read it. */
interface ReadSoFar {
  chunks: Uint8Array[];
  size: number;
  isEnded: boolean;
}

/**
 * A fetch whose answer with a good status is a stream of events or a thrown NoStreamAnswerError.
 * An answer with another status comes back as it is. Given no fetch, it takes the global one at
 * the moment of the request.
 */
export function streamGuardedFetch(fetchImpl: typeof fetch | undefined): typeof fetch {
  return async (input, init) => {
    // Read before the wait: the options are the caller's, who may put another signal into them.
    const signal = init?.signal;
    const answer = await (fetchImpl ?? globalThis.fetch)(input, init);
    return answer.ok ? streamOf(answer, signal) : answer;
  };
}

/**
 * The answer with its whole body, when that starts as a stream of events or its start does not
 * tell. A stop ends a read under way, and is thrown as the signal's reason itself.
 */
async function streamOf(answer: Response, signal: Signal): Promise<Response> {
  if (answer.body === null) throw noStreamOf(answer, new Uint8Array());
  const reader: Reader = answer.body.getReader();
  const cancel = () => cancelUnawaited(reader, signal?.reason);
  signal?.addEventListener('abort', cancel);
  try {
    // A signal stopped before now tells its listeners nothing more.
    if (signal?.aborted) cancel();
    signal?.throwIfAborted();
    const read: ReadSoFar = { chunks: [], size: 0, isEnded: false };
    if (await startsAsStream(reader, signal, read)) return handedOn(answer, reader, read.chunks);
    while (!read.isEnded && read.size < NO_STREAM_BODY_MAX_BYTES) {
      await readMore(reader, signal, read);
    }
    if (!read.isEnded) cancelUnawaited(reader);
    throw noStreamOf(answer, firstBytes(read, NO_STREAM_BODY_MAX_BYTES));
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** Reads until the start is told, the body ends or the start's bound is reached; one not told by its bound is taken for a stream. */
async function startsAsStream(reader: Reader, signal: Signal, read: ReadSoFar): Promise<boolean> {
  let start: BodyStart = 'blank';
  while (start === 'blank' || start === 'partial') {
    if (read.isEnded) return false;
    if (read.size >= STREAM_START_MAX_BYTES) return true;
    await readMore(reader, signal, read);
    start = bodyStart(firstBytes(read, STREAM_START_MAX_BYTES));
  }
  return start === 'stream';
}

/** One read of the body. Throws the reason of a stop, whatever the read gave or threw. */
async function readMore(reader: Reader, signal: Signal, read: ReadSoFar): Promise<void> {
  const { done, value } = await reader.read().finally(() => signal?.throwIfAborted());
  read.isEnded = done;
  if (value === undefined) return;
  read.chunks.push(value);
  read.size += value.length;
}

function firstBytes({ chunks, size }: ReadSoFar, most: number): Uint8Array {
  return Buffer.concat(chunks, Math.min(size, most));
}

/** The answer with what was read of its body put back, and the rest read only as it is asked for. */
function handedOn(answer: Response, reader: Reader, read: Uint8Array[]): Response {
  const chunks = [...read];
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = chunks.shift() ?? (await reader.read()).value;
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  const { status, statusText, headers } = answer;
  return new Response(body, { status, statusText, headers });
}

function noStreamOf(answer: Response, bytes: Uint8Array): Error {
  const headers = Object.fromEntries(answer.headers);
  return noStreamAnswer({ status: answer.status, headers, bytes });
}

/** Tells the body it is wanted no more. Its source may never answer that, or fail it: neither is waited for. */
function cancelUnawaited(reader: Reader, reason?: unknown): void {
  reader.cancel(reason).catch(() => {});
}
