import { getEventListeners } from 'node:events';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CONNECT_DEADLINE_MS, readStream, SILENCE_MS } from '../../tools/events/read-stream.ts';
import type { StreamBreak, StreamRequest } from '../../types/events.ts';
import { fakeStream, stallingAnswer, stubFetch } from '../fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const PORT = 4100;
const TOKEN = '0123456789abcdef'.repeat(4);
const CREATED_AT = 1796185571949;

const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;
const STORED = `id: 4\nevent: job.split\ndata: {"id":4,"channel":"work","type":"job.split","payload":{"id":7,"halves":[8,9]},"createdAt":${CREATED_AT}}\n\n`;
const FLEETING = `event: job.started\ndata: {"id":null,"channel":"work","type":"job.started","payload":{"id":7,"kind":"translate","scope":"scene"},"createdAt":${CREATED_AT}}\n\n`;

const PING_FRAME = { kind: 'ping' };
const STORED_FRAME = {
  kind: 'event',
  event: {
    id: 4,
    channel: 'work',
    type: 'job.split',
    payload: { id: 7, halves: [8, 9] },
    createdAt: CREATED_AT,
  },
};
const FLEETING_FRAME = {
  kind: 'event',
  event: {
    id: null,
    channel: 'work',
    type: 'job.started',
    payload: { id: 7, kind: 'translate', scope: 'scene' },
    createdAt: CREATED_AT,
  },
};

type Frame = Parameters<StreamRequest['onFrame']>[0];
type FetchAnswer = Parameters<typeof stubFetch>[0];
type FetchCalls = ReturnType<typeof stubFetch>;
type FakeStream = ReturnType<typeof fakeStream>;

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// Only the rows that need the desktop program install its shell: a row in a browser runs with
// none at all.
let hasFakeShell = false;

function installShell(answer: (command: string) => unknown): void {
  fakeShell(answer);
  hasFakeShell = true;
}

function inDesktop(): void {
  installShell(() => ({ port: PORT, token: TOKEN }));
}

function stalled(): Promise<Response> {
  return new Promise(() => {});
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// The backend answers with a stream of these chunks, and ends it.
function sending(...chunks: string[]): FetchCalls {
  return stubFetch((call) => {
    const stream = fakeStream(call);
    for (const chunk of chunks) {
      stream.send(chunk);
    }
    stream.end();
    return stream.response;
  });
}

// The backend answers with a stream the test writes as it goes.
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
      throw new Error('The backend was not asked yet.');
    }
    return stream;
  };
  return { calls, body };
}

// One connection read from its start: the frames it gave, and whether it has ended.
function startReading(position: number | null = null, onFrame?: StreamRequest['onFrame']) {
  const caller = new AbortController();
  const frames: Frame[] = [];
  let hasEnded = false;
  const done = readStream({
    position,
    signal: caller.signal,
    onFrame: (frame) => {
      frames.push(frame);
      return onFrame?.(frame) ?? null;
    },
  }).then((result) => {
    hasEnded = true;
    return result;
  });
  return { caller, frames, done, hasEnded: () => hasEnded };
}

// Every return leaves nothing behind: the fetch aborted, no timer, no listener on the caller.
function expectReleased(calls: FetchCalls, caller: AbortController): void {
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  if (hasFakeShell) {
    removeFakeShell();
    hasFakeShell = false;
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// First in the file, so that nothing of a fake shell is left: no window, no isTauri, no IPC.
describe('readStream in a browser', () => {
  test("reads the page's own events route with its cookie and no token", async () => {
    const calls = sending(PING);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'ended' });
    expect(reading.frames).toEqual([PING_FRAME]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/events');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.has(LAUNCH_TOKEN_HEADER)).toBe(false);
    expect(calls[0]?.credentials).toBe('same-origin');
    expect(calls[0]?.redirect).toBe('error');
  });

  test('a signal aborted before the call gives null, with no fetch', async () => {
    const calls = sending(PING);
    const caller = new AbortController();
    caller.abort();

    const result = await readStream({ position: null, signal: caller.signal, onFrame: () => null });

    expect(result).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('readStream inside the desktop program', () => {
  test('reads the events of the backend on this machine with the token', async () => {
    inDesktop();
    const calls = sending(PING);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'ended' });
    expect(reading.frames).toEqual([PING_FRAME]);
    expect(calls[0]?.url).toBe('http://127.0.0.1:4100/api/events');
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
    expect(calls[0]?.credentials).toBe('omit');
    expect(calls[0]?.redirect).toBe('error');
  });

  test("without the backend it gives the shell's failure and asks nothing", async () => {
    const failure = { code: 'exited', detail: 'the backend exited with code 3' };
    installShell(() => Promise.reject(failure));
    const calls = sending(PING);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'no_backend', failure });
    expect(calls).toHaveLength(0);
    expect(getEventListeners(reading.caller.signal, 'abort')).toHaveLength(0);
  });

  test("a stop while the shell is asked gives null at once, and the shell's answer fetches nothing", async () => {
    const late = Promise.withResolvers<unknown>();
    installShell(() => late.promise);
    const calls = sending(PING);
    const reading = startReading();
    await settle();

    reading.caller.abort();
    await settle();
    expect(reading.hasEnded()).toBe(true);
    expect(await reading.done).toBeNull();

    late.resolve({ port: PORT, token: TOKEN });
    await settle();
    expect(calls).toHaveLength(0);
    expect(getEventListeners(reading.caller.signal, 'abort')).toHaveLength(0);
  });
});

describe('the position', () => {
  test('a known position is sent as Last-Event-ID', async () => {
    const calls = sending();

    await startReading(7).done;

    expect(calls[0]?.headers.get('last-event-id')).toBe('7');
  });

  test('no position sends no Last-Event-ID', async () => {
    const calls = sending();

    await startReading(null).done;

    expect(calls[0]?.headers.has('last-event-id')).toBe(false);
  });
});

describe('frames', () => {
  test('two frames in one chunk reach onFrame in order', async () => {
    sending(`${STORED}${FLEETING}`);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'ended' });
    expect(reading.frames).toEqual([STORED_FRAME, FLEETING_FRAME]);
  });

  test('a frame split across chunks reaches onFrame once whole', async () => {
    const { body } = streaming();
    const reading = startReading();
    await settle();

    body().send(STORED.slice(0, 40));
    await settle();
    expect(reading.frames).toEqual([]);

    body().send(STORED.slice(40));
    await settle();
    expect(reading.frames).toEqual([STORED_FRAME]);
    expect(reading.hasEnded()).toBe(false);
  });

  test('a content type with parameters, in any case, is an event stream', async () => {
    stubFetch(
      () =>
        new Response(PING, {
          headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' },
        }),
    );
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'ended' });
    expect(reading.frames).toEqual([PING_FRAME]);
  });
});

describe('the breaks of a connection', () => {
  test('a fetch that rejects without an abort is unreachable', async () => {
    const calls = stubFetch(() => Promise.reject(new TypeError('fetch failed')));
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'unreachable' });
    expectReleased(calls, reading.caller);
  });

  test.each([
    {
      name: 'a refusal with its code',
      answer: () => json(401, { error: { code: 'auth.token_invalid' } }),
      result: { kind: 'refused', httpStatus: 401, code: 'auth.token_invalid' },
    },
    {
      name: 'a refusal whose body is not JSON',
      answer: () => new Response('Internal Server Error', { status: 500 }),
      result: { kind: 'refused', httpStatus: 500, code: null },
    },
    {
      name: 'an answer that is not an event stream',
      answer: () => json(200, { events: [] }),
      result: { kind: 'not_a_stream' },
    },
    {
      name: 'an event stream with no body',
      answer: () => new Response(null, { headers: { 'content-type': 'text/event-stream' } }),
      result: { kind: 'ended' },
    },
  ])('$name ends the connection', async ({ answer, result }) => {
    const calls = stubFetch(answer);
    const reading = startReading();

    expect(await reading.done).toEqual(result);
    expect(reading.frames).toEqual([]);
    expectReleased(calls, reading.caller);
  });

  test('the end of the body is ended', async () => {
    const calls = sending(PING);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'ended' });
    expectReleased(calls, reading.caller);
  });

  test('a body that breaks without an abort is broken', async () => {
    const { calls, body } = streaming();
    const reading = startReading();
    await settle();

    body().fail(new TypeError('terminated'));

    expect(await reading.done).toEqual({ kind: 'broken' });
    expectReleased(calls, reading.caller);
  });

  test('an unreadable frame ends the connection, and what follows it is not read', async () => {
    const calls = sending(PING, 'event: job.started\ndata: {"id":\n\n', STORED);
    const reading = startReading();

    expect(await reading.done).toEqual({ kind: 'unreadable' });
    expect(reading.frames).toEqual([PING_FRAME]);
    expectReleased(calls, reading.caller);
  });

  test('a break that onFrame returns ends the connection with it', async () => {
    const calls = sending(`${PING}${STORED}`);
    const handlerBreak: StreamBreak = { kind: 'handler', detail: 'the page failed' };
    const reading = startReading(null, () => handlerBreak);

    expect(await reading.done).toEqual(handlerBreak);
    expect(reading.frames).toEqual([PING_FRAME]);
    expectReleased(calls, reading.caller);
  });
});

describe('the time limits', () => {
  test.each<{ name: string; answer: FetchAnswer }>([
    { name: 'no headers', answer: stalled },
    { name: "a refusal's body that stalls", answer: (call) => stallingAnswer(call, 500) },
  ])('$name is connect_timeout at the connect limit', async ({ answer }) => {
    const calls = stubFetch(answer);
    const reading = startReading();
    await settle();

    vi.advanceTimersByTime(CONNECT_DEADLINE_MS - 1);
    await settle();
    expect(reading.hasEnded()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(await reading.done).toEqual({ kind: 'connect_timeout' });
    expectReleased(calls, reading.caller);
  });

  test('silence is silent at the limit, and not a millisecond before', async () => {
    const { calls } = streaming();
    const reading = startReading();
    await settle();

    vi.advanceTimersByTime(SILENCE_MS - 1);
    await settle();
    expect(reading.hasEnded()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(await reading.done).toEqual({ kind: 'silent' });
    expectReleased(calls, reading.caller);
  });

  test('a ping starts the silence again', async () => {
    const { calls, body } = streaming();
    const reading = startReading();
    await settle();

    vi.advanceTimersByTime(SILENCE_MS - 1);
    body().send(PING);
    await settle();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    await settle();
    expect(reading.hasEnded()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(await reading.done).toEqual({ kind: 'silent' });
    expect(reading.frames).toEqual([PING_FRAME]);
    expectReleased(calls, reading.caller);
  });
});

describe('the stop', () => {
  test('a stop before the answer gives null and aborts the fetch', async () => {
    const calls = stubFetch(stalled);
    const reading = startReading();
    await settle();

    reading.caller.abort();

    expect(await reading.done).toBeNull();
    expectReleased(calls, reading.caller);
  });

  test('a stop mid-stream gives null and aborts the fetch', async () => {
    const { calls, body } = streaming();
    const reading = startReading();
    await settle();
    body().send(PING);
    await settle();

    reading.caller.abort();

    expect(await reading.done).toBeNull();
    expect(reading.frames).toEqual([PING_FRAME]);
    expectReleased(calls, reading.caller);
  });

  test('a stop that onFrame makes gives null', async () => {
    const calls = sending(`${PING}${STORED}`);
    const caller = new AbortController();

    const result = await readStream({
      position: null,
      signal: caller.signal,
      onFrame: () => {
        caller.abort();
        return null;
      },
    });

    expect(result).toBeNull();
    expectReleased(calls, caller);
  });
});
