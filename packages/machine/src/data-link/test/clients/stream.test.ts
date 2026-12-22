import { getEventListeners } from 'node:events';
import { MACHINE_EVENTS_PATH, MACHINE_PING_MS } from '@mythori/shared/contract/machine-link.ts';
import type { MachineEvent } from '@mythori/shared/types/machine-link.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CONNECT_DEADLINE_MS, readEvents, SILENCE_MS } from '../../clients/stream.ts';
import type { DataAddress } from '../../types/data-link.ts';
import { fakeStream, stubFetch } from '../fake-data.ts';

const ADDRESS: DataAddress = { baseUrl: 'http://127.0.0.1:4100', token: 'token-a' };
const MARKED_TOKEN = 'marked-token-5d1c9e';

// The two halves of a token around a character no header value may hold.
const TOKEN_START = 'token-start-6b1e';
const TOKEN_END = 'token-end-c93f';
const UNSENDABLE_TOKENS = [
  { name: 'a line feed', token: `${TOKEN_START}\n${TOKEN_END}` },
  { name: 'a carriage return', token: `${TOKEN_START}\r${TOKEN_END}` },
  { name: 'a NUL', token: `${TOKEN_START}\0${TOKEN_END}` },
  { name: 'a character beyond Latin-1', token: `${TOKEN_START}\u0101${TOKEN_END}` },
];

const PING_AT = 1796185571949;
const PING_FRAME = `event: ping\ndata: ${PING_AT}\n\n`;

// Two pings apart: well within the silence limit, while three such gaps are well past it.
const FRAME_GAP_MS = 2 * MACHINE_PING_MS;
// Longer than the silence limit.
const HOLD_MS = 4 * MACHINE_PING_MS;

type FakeStream = ReturnType<typeof fakeStream>;

interface Outcome {
  events: MachineEvent[];
  error: Error | null;
}

// Only the timers the code under test sets: setImmediate and the streams keep running.
function useFakeTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

function pingFrame(at: number): string {
  return `event: ping\ndata: ${at}\n\n`;
}

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// Reads the events to their end: those that came, and the error the end threw, if any.
async function readAll(events: AsyncGenerator<MachineEvent>): Promise<Outcome> {
  const read: MachineEvent[] = [];
  try {
    for await (const event of events) {
      read.push(event);
    }
  } catch (error) {
    return { events: read, error: error as Error };
  }
  return { events: read, error: null };
}

function startReading(events: AsyncGenerator<MachineEvent>) {
  let hasEnded = false;
  const outcome = readAll(events).then((result) => {
    hasEnded = true;
    return result;
  });
  return { outcome, hasEnded: () => hasEnded };
}

// data answers with a body that holds these chunks and then ends.
function sending(...chunks: string[]) {
  return stubFetch((call) => {
    const stream = fakeStream(call);
    for (const chunk of chunks) {
      stream.send(chunk);
    }
    stream.end();
    return stream.response;
  });
}

// data answers with a body the test writes as it goes.
function streaming() {
  const streams: FakeStream[] = [];
  const calls = stubFetch((call) => {
    const stream = fakeStream(call);
    streams.push(stream);
    return stream.response;
  });
  const body = (): FakeStream => {
    const [stream] = streams;
    if (stream === undefined) {
      throw new Error('data was not asked yet.');
    }
    return stream;
  };
  return { calls, body };
}

function neverAnswering() {
  return stubFetch(() => Promise.withResolvers<Response>().promise);
}

function messagesOf(error: unknown): string[] {
  const messages: string[] = [];
  let current = error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages;
}

const refusals = [
  {
    name: 'a refusal with an error code',
    answer: () => Response.json({ error: { code: 'auth.token_invalid' } }, { status: 401 }),
    message: 'data refused the event stream: 401 auth.token_invalid',
  },
  {
    name: 'a refusal whose body is not JSON',
    answer: () => new Response('Internal Server Error', { status: 500 }),
    message: 'data refused the event stream: 500',
  },
  {
    name: 'an answer that is not an event stream',
    answer: () => Response.json({ events: [] }),
    message: 'data answered with application/json instead of an event stream',
  },
  {
    name: 'a connection that cannot be made',
    answer: (): Response => {
      const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:4100'), {
        code: 'ECONNREFUSED',
      });
      throw new TypeError('fetch failed', { cause });
    },
    message: 'data cannot be reached: ECONNREFUSED',
  },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('readEvents: the request and its refusals', () => {
  test('asks for the event stream with GET, the launch token and no body', async () => {
    const calls = sending();
    await readAll(readEvents(ADDRESS));
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${ADDRESS.baseUrl}${MACHINE_EVENTS_PATH}`);
    expect(call?.method).toBe('GET');
    expect(call?.headers.get('x-launch-token')).toBe(ADDRESS.token);
    expect(call?.body).toBeNull();
  });

  // A followed redirect would carry the token to wherever it points: fetch drops only its own
  // credentials on the way.
  test('follows no redirect, and one ends as an unreachable data without the token', async () => {
    const calls = stubFetch(() => {
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    });
    const { error } = await readAll(readEvents({ ...ADDRESS, token: MARKED_TOKEN }));
    expect(calls[0]?.redirect).toBe('error');
    expect(error?.message).toBe('data cannot be reached: unexpected redirect');
    for (const message of messagesOf(error)) {
      expect(message).not.toContain(MARKED_TOKEN);
    }
  });

  test.each(refusals)(
    '$name throws its reason and leaves no timer',
    async ({ answer, message }) => {
      useFakeTimers();
      stubFetch(answer);
      const { events, error } = await readAll(readEvents(ADDRESS));
      expect(events).toEqual([]);
      expect(error?.message).toBe(message);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(refusals)('$name keeps the token out of every message', async ({ answer }) => {
    stubFetch(answer);
    const { error } = await readAll(readEvents({ ...ADDRESS, token: MARKED_TOKEN }));
    const messages = messagesOf(error);
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) {
      expect(message).not.toContain(MARKED_TOKEN);
    }
  });
});

describe('readEvents: frames', () => {
  test('a ping frame gives a ping with its time', async () => {
    sending(PING_FRAME);
    const { events } = await readAll(readEvents(ADDRESS));
    expect(events).toEqual([{ type: 'ping', at: PING_AT }]);
  });

  test('a frame cut inside its data line gives the same ping', async () => {
    sending('event: ping\ndata: 17961', '85571949\n\n');
    const { events } = await readAll(readEvents(ADDRESS));
    expect(events).toEqual([{ type: 'ping', at: PING_AT }]);
  });

  test('two frames in one chunk give two pings in order', async () => {
    sending(pingFrame(1) + pingFrame(2));
    const { events } = await readAll(readEvents(ADDRESS));
    expect(events).toEqual([
      { type: 'ping', at: 1 },
      { type: 'ping', at: 2 },
    ]);
  });

  test('an event of another name throws, naming it', async () => {
    sending('event: surprise\ndata: 1\n\n');
    const { error } = await readAll(readEvents(ADDRESS));
    expect(error?.message).toBe('data sent an unknown event "surprise"');
  });

  test('a frame with no event name throws as an unknown event', async () => {
    sending('data: 1\n\n');
    const { error } = await readAll(readEvents(ADDRESS));
    expect(error?.message).toBe('data sent an unknown event with no name');
  });

  test.each(['not a number', '"1"', ''])('a ping with the data %j throws', async (data) => {
    sending(`event: ping\ndata: ${data}\n\n`);
    const { events, error } = await readAll(readEvents(ADDRESS));
    expect(events).toEqual([]);
    expect(error?.message).toBe('data sent an unreadable ping');
  });

  test('a body that ends throws', async () => {
    sending();
    const { error } = await readAll(readEvents(ADDRESS));
    expect(error?.message).toBe('data ended the event stream');
  });

  test('a body that breaks throws with its reason and leaves no timer', async () => {
    useFakeTimers();
    stubFetch((call) => {
      const stream = fakeStream(call);
      stream.fail(new TypeError('terminated'));
      return stream.response;
    });
    const { error } = await readAll(readEvents(ADDRESS));
    expect(error?.message).toBe('the event stream broke: terminated');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('readEvents: time limits', () => {
  test('data that sends no headers in time is given up', async () => {
    useFakeTimers();
    const calls = neverAnswering();
    const reading = startReading(readEvents(ADDRESS));
    await vi.advanceTimersByTimeAsync(CONNECT_DEADLINE_MS - 1);
    expect(reading.hasEnded()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { error } = await reading.outcome;
    expect(error?.message).toBe('data did not answer in 10 s');
    expect(calls[0]?.signal.aborted).toBe(true);
  });

  // The connect limit still runs while the refusal's body is read: its reason, not the bare
  // status, says why the stream did not open.
  test('a refusal whose body never ends is given up at the connect limit', async () => {
    useFakeTimers();
    const calls = stubFetch(
      (call) => fakeStream(call, { status: 500, contentType: 'application/json' }).response,
    );
    const reading = startReading(readEvents(ADDRESS));
    await vi.advanceTimersByTimeAsync(CONNECT_DEADLINE_MS);
    const { error } = await reading.outcome;
    expect(error?.message).toBe('data did not answer in 10 s');
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a stream silent for the whole limit is given up', async () => {
    useFakeTimers();
    streaming();
    const reading = startReading(readEvents(ADDRESS));
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1);
    expect(reading.hasEnded()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { error } = await reading.outcome;
    expect(error?.message).toBe('data sent nothing for 45 s');
  });

  test('frames that come within the limit keep the stream open however long it runs', async () => {
    useFakeTimers();
    const data = streaming();
    const reading = startReading(readEvents(ADDRESS));
    const times = [FRAME_GAP_MS, 2 * FRAME_GAP_MS, 3 * FRAME_GAP_MS];
    for (const at of times) {
      await vi.advanceTimersByTimeAsync(FRAME_GAP_MS);
      data.body().send(pingFrame(at));
    }
    await settle();
    expect(reading.hasEnded()).toBe(false);
    data.body().end();
    const { events } = await reading.outcome;
    expect(events.map((event) => event.at)).toEqual(times);
  });

  test('a consumer that holds an event longer than the limit gets the frame queued meanwhile', async () => {
    useFakeTimers();
    const data = streaming();
    const events = readEvents(ADDRESS);
    const first = events.next();
    await settle();
    data.body().send(pingFrame(1));
    await first;
    expect(vi.getTimerCount()).toBe(0);
    data.body().send(pingFrame(2));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    const second = await events.next();
    expect(second).toEqual({ done: false, value: { type: 'ping', at: 2 } });
    await events.return(undefined);
  });
});

describe('readEvents: stops', () => {
  test('a signal aborted before the call ends at once, without asking data', async () => {
    const calls = sending(PING_FRAME);
    const { events, error } = await readAll(readEvents(ADDRESS, AbortSignal.abort()));
    expect(events).toEqual([]);
    expect(error).toBeNull();
    expect(calls).toHaveLength(0);
  });

  // The code's connect and silence limits are fake in the next two tests and never advanced, so
  // only the stop can end the reading: a test that runs into its timeout says it was not heard.
  test('a stop while the headers are awaited ends without an error', async () => {
    useFakeTimers();
    const calls = neverAnswering();
    const controller = new AbortController();
    const reading = startReading(readEvents(ADDRESS, controller.signal));
    await settle();
    controller.abort();
    const { error } = await reading.outcome;
    expect(error).toBeNull();
    expect(calls[0]?.signal.aborted).toBe(true);
  });

  test('a stop while a frame is awaited ends without an error and closes the connection', async () => {
    useFakeTimers();
    const data = streaming();
    const controller = new AbortController();
    const reading = startReading(readEvents(ADDRESS, controller.signal));
    await settle();
    controller.abort();
    const { error } = await reading.outcome;
    expect(error).toBeNull();
    expect(data.calls[0]?.signal.aborted).toBe(true);
  });

  // The second frame came in the same chunk, so its read is answered before the stop's abort
  // can break the body.
  test('a stop while the next frame is already read gives no more events', async () => {
    stubFetch((call) => {
      const stream = fakeStream(call);
      stream.send(pingFrame(1) + pingFrame(2));
      return stream.response;
    });
    const controller = new AbortController();
    const events = readEvents(ADDRESS, controller.signal);
    await events.next();
    const next = events.next();
    controller.abort();
    expect(await next).toEqual({ done: true, value: undefined });
  });

  test('an end leaves no listener on the caller signal', async () => {
    sending();
    const controller = new AbortController();
    await readAll(readEvents(ADDRESS, controller.signal));
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('a consumer that leaves the loop closes the connection and leaves no timer', async () => {
    useFakeTimers();
    const calls = stubFetch((call) => {
      const stream = fakeStream(call);
      stream.send(PING_FRAME);
      return stream.response;
    });
    for await (const event of readEvents(ADDRESS)) {
      expect(event.at).toBe(PING_AT);
      break;
    }
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('readEvents: a token that cannot be sent', () => {
  // fetch refuses such a token before the request leaves, and its error quotes the whole value.
  test.each(UNSENDABLE_TOKENS)(
    'a token with $name is refused before any request, and no message holds it',
    async ({ token }) => {
      const calls = sending(PING_FRAME);
      const { events, error } = await readAll(readEvents({ ...ADDRESS, token }));
      expect(events).toEqual([]);
      expect(calls).toHaveLength(0);
      expect(error?.message).toBe('the launch token is not a valid header value');
      for (const message of messagesOf(error)) {
        expect(message).not.toContain(TOKEN_START);
        expect(message).not.toContain(TOKEN_END);
      }
    },
  );
});

describe('readEvents: an address the token may not go to', () => {
  test('plain http to another machine is refused at the first read, before any request', async () => {
    const calls = sending(PING_FRAME);
    const events = readEvents({ ...ADDRESS, baseUrl: 'http://data.example' });
    await expect(events.next()).rejects.toThrow(
      new Error(
        "data's address is plain http to another machine: the launch token goes there only over https",
      ),
    );
    expect(calls).toHaveLength(0);
  });
});
