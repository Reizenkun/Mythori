// Long enough for a frame that is on its way, short enough that a frame that never comes fails
// the test quickly.
const READ_LIMIT_MS = 1000;

const FRAME_END = '\n\n';

// Through app.handle() the body's chunks are strings; over a socket they are bytes.
type BodyChunk = string | Uint8Array;

type ReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<BodyChunk>['read']>>;

function timeLeft(ms: number): { elapsed: Promise<null>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, ms);
  });
  return { elapsed, cancel: () => clearTimeout(timer) };
}

/**
 * Reads a server-sent event stream's body frame by frame. `until` reads on until the frames
 * read so far satisfy the condition or the body ends, and gives every whole frame read so far,
 * without its closing blank line; `toEnd` reads to the end of the body. A read rejects with the
 * text read so far when the time limit passes first.
 */
export function readFrames(response: Response) {
  if (response.body === null) {
    throw new Error('The response has no body.');
  }
  const reader: ReadableStreamDefaultReader<BodyChunk> = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let isEnded = false;
  // A read the time limit cut off stays pending: the next call takes its chunk.
  let pendingRead: Promise<ReadResult> | null = null;

  function wholeFrames(): string[] {
    const parts = text.split(FRAME_END);
    return parts.slice(0, -1);
  }

  function overLimit(limitMs: number): Error {
    return new Error(`The read took over ${limitMs} ms. Read so far: ${JSON.stringify(text)}`);
  }

  async function until(
    isDone: (frames: readonly string[]) => boolean,
    limitMs = READ_LIMIT_MS,
  ): Promise<string[]> {
    const deadline = Date.now() + limitMs;
    while (!isEnded && !isDone(wholeFrames())) {
      // A body that always has a chunk ready wins every race against the timer, so the clock is
      // read before each read too.
      if (Date.now() >= deadline) {
        throw overLimit(limitMs);
      }
      pendingRead ??= reader.read();
      const limit = timeLeft(deadline - Date.now());
      const result = await Promise.race([pendingRead, limit.elapsed]);
      limit.cancel();
      if (result === null) {
        throw overLimit(limitMs);
      }
      pendingRead = null;
      if (result.done) {
        isEnded = true;
        break;
      }
      const chunk = result.value;
      text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    }
    return wholeFrames();
  }

  function toEnd(limitMs = READ_LIMIT_MS): Promise<string[]> {
    return until(() => false, limitMs);
  }

  return { until, toEnd };
}
