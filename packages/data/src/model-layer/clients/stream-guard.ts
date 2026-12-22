import {
  dataLineFinder,
  NO_STREAM_BODY_MAX_BYTES,
  noStreamAnswer,
} from '../tools/no-stream-answer.ts';

type Signal = AbortSignal | null | undefined;
type Reader = ReadableStreamDefaultReader<Uint8Array>;

/**
 * A fetch whose answer with a good status comes back when it is, or may be, a stream of events,
 * and is thrown as a NoStreamAnswerError when it is none. An answer with another status comes back
 * as it is. Given no fetch, it takes the global one at the moment of the request.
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
 * The answer with its whole body, once one of its lines is an event's data or it reaches the
 * bound. A body that ended before either is thrown. A stop ends a read under way, and is thrown as
 * the signal's reason itself.
 */
async function streamOf(answer: Response, signal: Signal): Promise<Response> {
  if (answer.body === null) {
    signal?.throwIfAborted();
    throw noStreamOf(answer, new Uint8Array());
  }
  const reader: Reader = answer.body.getReader();
  const cancel = () => cancelUnawaited(reader, signal?.reason);
  signal?.addEventListener('abort', cancel);
  try {
    // A signal stopped before now tells its listeners nothing more. The first read ends at once.
    if (signal?.aborted) cancel();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const hasDataLine = dataLineFinder();
    while (true) {
      // A stop is thrown whatever the read gave or threw.
      const { done, value } = await reader.read().finally(() => signal?.throwIfAborted());
      if (done) throw noStreamOf(answer, Buffer.concat(chunks));
      chunks.push(value);
      size += value.length;
      // The size comes first: whatever the size of a chunk, no more than 65,535 bytes are scanned.
      const isStream = size >= NO_STREAM_BODY_MAX_BYTES || hasDataLine(value);
      if (isStream) return handedOn(answer, reader, chunks);
    }
  } catch (error) {
    // Whatever was thrown, nobody reads the body further. One that ended, failed or was let go
    // already takes no notice.
    cancelUnawaited(reader, error);
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** The answer with what was read of its body put back, and the rest read only as it is asked for. */
function handedOn(answer: Response, reader: Reader, chunks: readonly Uint8Array[]): Response {
  // An index, not `shift()`: that took 4 seconds over 65,536 chunks of one byte.
  let given = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const kept = chunks[given];
        if (kept !== undefined) {
          given += 1;
          controller.enqueue(kept);
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  // Without the reason phrase: Response refuses one outside Latin-1 or with a control character,
  // which fetch itself gives as it came, and nothing in the SDK reads the phrase of a good answer.
  const { status, headers } = answer;
  return new Response(body, { status, headers });
}

function noStreamOf(answer: Response, bytes: Uint8Array): Error {
  const headers = Object.fromEntries(answer.headers);
  return noStreamAnswer({ status: answer.status, headers, bytes });
}

/** Tells the body it is wanted no more. Its source may never answer that, or fail it: neither is waited for. */
function cancelUnawaited(reader: Reader, reason: unknown): void {
  reader.cancel(reason).catch(() => {});
}
