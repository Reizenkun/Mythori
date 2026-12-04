import type { EventSourceMessage } from 'eventsource-parser';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import type { Connection } from '../../types/connection.ts';
import type { StreamBreak, StreamRequest } from '../../types/events.ts';
import { toRefusal } from '../api/index.ts';
import { readConnection } from '../connection/index.ts';
import { toFrame } from './frame.ts';

/**
 * The longest wait for the stream's headers once the connection is known, a refusal's body
 * included.
 */
export const CONNECT_DEADLINE_MS = 10_000;
/** The longest wait for one read of the stream: three of the server's 15 s pings. */
export const SILENCE_MS = 45_000;

const EVENTS_PATH = '/api/events';
const EVENT_STREAM_TYPE = 'text/event-stream';
const LAST_EVENT_ID_HEADER = 'Last-Event-ID';

type LimitCause = 'connect_timeout' | 'silent';
type StopCause = 'stopped' | LimitCause;
type Messages = ReadableStreamDefaultReader<EventSourceMessage>;

// The connection's own abort and its one time limit: the first cause to stop it is the one the
// connection reports, whatever step met the abort.
interface StreamWatch {
  signal: AbortSignal;
  cause: () => StopCause | null;
  limit: (ms: number, cause: LimitCause) => void;
  clearLimit: () => void;
  release: () => void;
}

/**
 * Reads one connection of the event stream until its first break, and never throws. Null: the
 * caller's signal stopped it. The connect limit runs from the fetch until the headers, a refusal's
 * body included; the silence limit runs only while a read waits. A redirect is not followed: it is
 * unreachable.
 */
export async function readStream(request: StreamRequest): Promise<StreamBreak | null> {
  const connection = await readConnection(request.signal);
  if (connection.status === 'stopped') {
    return null;
  }
  if (connection.status === 'failed') {
    return { kind: 'no_backend', failure: connection.failure };
  }
  // The signal may abort in the one turn between the shell's answer and this line: no test can
  // aim at that gap, but no fetch may leave after a stop.
  if (request.signal.aborted) {
    return null;
  }
  const watch = watchStream(request.signal);
  try {
    const end = await readConnected(connection.connection, request, watch);
    const cause = watch.cause();
    if (cause === null) {
      return end;
    }
    return cause === 'stopped' ? null : { kind: cause };
  } finally {
    watch.release();
  }
}

async function readConnected(
  connection: Connection,
  request: StreamRequest,
  watch: StreamWatch,
): Promise<StreamBreak> {
  watch.limit(CONNECT_DEADLINE_MS, 'connect_timeout');
  let response: Response;
  try {
    response = await fetch(
      connection.baseUrl + EVENTS_PATH,
      initOf(connection, request.position, watch.signal),
    );
  } catch {
    return { kind: 'unreachable' };
  }
  if (!response.ok) {
    return refusalOf(response);
  }
  watch.clearLimit();
  if (!isEventStream(response.headers.get('content-type'))) {
    return { kind: 'not_a_stream' };
  }
  if (response.body === null) {
    return { kind: 'ended' };
  }
  const messages = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();
  return readFrames(messages, request.onFrame, watch);
}

function initOf(connection: Connection, position: number | null, signal: AbortSignal): RequestInit {
  const headers =
    position === null
      ? connection.headers
      : { ...connection.headers, [LAST_EVENT_ID_HEADER]: String(position) };
  return {
    method: 'GET',
    headers,
    credentials: connection.credentials,
    // A followed redirect would take the token header along to wherever it leads.
    redirect: 'error',
    signal,
  };
}

// Read under the connect limit: a body that cannot be read names no code.
async function refusalOf(response: Response): Promise<StreamBreak> {
  const text = await response.text().catch(() => null);
  const refusal = text === null ? null : toRefusal(response.status, text);
  return { kind: 'refused', httpStatus: response.status, code: refusal?.code ?? null };
}

function isEventStream(contentType: string | null): boolean {
  const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
  return mediaType === EVENT_STREAM_TYPE;
}

// The limit runs only while a read waits, so a page slow to take a frame is not taken for
// silence from the backend.
async function readFrames(
  messages: Messages,
  onFrame: StreamRequest['onFrame'],
  watch: StreamWatch,
): Promise<StreamBreak> {
  for (;;) {
    watch.limit(SILENCE_MS, 'silent');
    let result: ReadableStreamReadResult<EventSourceMessage>;
    try {
      result = await messages.read();
    } catch {
      return { kind: 'broken' };
    } finally {
      watch.clearLimit();
    }
    if (result.done) {
      return { kind: 'ended' };
    }
    const frame = toFrame(result.value);
    if (frame.kind === 'unreadable') {
      return frame;
    }
    const end = onFrame(frame);
    if (end !== null) {
      return end;
    }
  }
}

function watchStream(callerSignal: AbortSignal): StreamWatch {
  const controller = new AbortController();
  let cause: StopCause | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (reason: StopCause): void => {
    if (cause === null) {
      cause = reason;
      controller.abort();
    }
  };
  const onCallerAbort = (): void => {
    stop('stopped');
  };
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  return {
    signal: controller.signal,
    cause: () => cause,
    limit: (ms, reason) => {
      timer = setTimeout(() => {
        stop(reason);
      }, ms);
    },
    clearLimit: () => {
      clearTimeout(timer);
    },
    release: () => {
      clearTimeout(timer);
      callerSignal.removeEventListener('abort', onCallerAbort);
      controller.abort();
    },
  };
}
