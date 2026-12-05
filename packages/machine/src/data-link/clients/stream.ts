import {
  MACHINE_EVENTS_PATH,
  MACHINE_PING_EVENT,
  MACHINE_PING_MS,
} from '@mythori/shared/contract/machine-link.ts';
import type { MachineEvent } from '@mythori/shared/types/machine-link.ts';
import { type EventSourceMessage, EventSourceParserStream } from 'eventsource-parser/stream';
import { causeText, refusalText, seconds, tokenHeader, urlOf } from '../tools/request.ts';
import type { DataAddress } from '../types/data-link.ts';

export const CONNECT_DEADLINE_MS = 10_000;
// Three missed pings: one late ping is no reason to drop the connection.
export const SILENCE_MS = 3 * MACHINE_PING_MS;

const EVENT_STREAM_TYPE = 'text/event-stream';
// A ping carries the time data sent it, in milliseconds.
const PING_TIME = /^\d+$/;

type Messages = ReadableStreamDefaultReader<EventSourceMessage>;

/** The connection's own abort, and the one time limit that runs at a time. */
class Connection {
  readonly #controller = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Aborts the connection with the reason once `ms` have passed, unless the limit is cleared. */
  limit(ms: number, reason: string): void {
    this.#timer = setTimeout(() => {
      this.#controller.abort(new Error(reason));
    }, ms);
  }

  clearLimit(): void {
    clearTimeout(this.#timer);
  }

  abort(): void {
    this.#controller.abort();
  }
}

// A call, not an inline test: TypeScript would keep the first test's answer across the awaits
// that follow, while the abort can come during any of them.
function isStopped(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

async function fetchEvents(address: DataAddress, connection: Connection): Promise<Response> {
  // Before the try: a token that cannot be sent is its own fault, not an unreachable data.
  const headers = tokenHeader(address);
  try {
    return await fetch(urlOf(address, MACHINE_EVENTS_PATH), {
      headers,
      // A followed redirect would take the token along: fetch drops only its own credentials.
      redirect: 'error',
      signal: connection.signal,
    });
  } catch (error) {
    connection.signal.throwIfAborted();
    throw new Error(`data cannot be reached: ${causeText(error)}`, { cause: error });
  }
}

function isEventStream(contentType: string | null): boolean {
  const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
  return mediaType === EVENT_STREAM_TYPE;
}

async function openStream(address: DataAddress, connection: Connection): Promise<Messages> {
  connection.limit(CONNECT_DEADLINE_MS, `data did not answer in ${seconds(CONNECT_DEADLINE_MS)}`);
  const response = await fetchEvents(address, connection);
  if (!response.ok) {
    const refusal = await refusalText(response, connection.signal);
    throw new Error(`data refused the event stream: ${refusal}`);
  }
  connection.clearLimit();
  const contentType = response.headers.get('content-type');
  if (!isEventStream(contentType)) {
    const answered = contentType ?? 'no content type';
    throw new Error(`data answered with ${answered} instead of an event stream`);
  }
  if (response.body === null) {
    throw new Error('data ended the event stream');
  }
  return response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();
}

// The limit runs only while the read waits, so a consumer that is slow to take the next event is
// not taken for silence from data.
async function readMessage(
  messages: Messages,
  connection: Connection,
): Promise<EventSourceMessage> {
  connection.limit(SILENCE_MS, `data sent nothing for ${seconds(SILENCE_MS)}`);
  const result = await messages.read().catch((error: unknown) => {
    connection.signal.throwIfAborted();
    throw new Error(`the event stream broke: ${causeText(error)}`, { cause: error });
  });
  connection.clearLimit();
  if (result.done) {
    throw new Error('data ended the event stream');
  }
  return result.value;
}

function toEvent(message: EventSourceMessage): MachineEvent {
  if (message.event !== MACHINE_PING_EVENT) {
    const name = message.event === undefined ? 'with no name' : `"${message.event}"`;
    throw new Error(`data sent an unknown event ${name}`);
  }
  const at = Number(message.data);
  const isTime = PING_TIME.test(message.data) && Number.isSafeInteger(at);
  if (!isTime) {
    throw new Error('data sent an unreadable ping');
  }
  return { type: 'ping', at };
}

/**
 * The events data sends the machine, read from its stream. A stop through the caller's signal
 * ends them quietly; any other end throws with its reason, and no reason holds the token.
 */
export async function* readEvents(
  address: DataAddress,
  signal?: AbortSignal,
): AsyncGenerator<MachineEvent> {
  if (isStopped(signal)) {
    return;
  }
  const connection = new Connection();
  const onStop = (): void => {
    connection.abort();
  };
  signal?.addEventListener('abort', onStop, { once: true });
  try {
    const messages = await openStream(address, connection);
    while (!isStopped(signal)) {
      const message = await readMessage(messages, connection);
      if (isStopped(signal)) {
        return;
      }
      yield toEvent(message);
    }
  } catch (error) {
    // The stop aborts the connection, and the wait it cut short fails with that abort.
    if (isStopped(signal)) {
      return;
    }
    throw error;
  } finally {
    connection.clearLimit();
    signal?.removeEventListener('abort', onStop);
    connection.abort();
  }
}
