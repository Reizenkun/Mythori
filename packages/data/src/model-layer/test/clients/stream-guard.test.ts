import { describe, expect, test, vi } from 'vitest';
import { streamGuardedFetch } from '../../clients/stream-guard.ts';
import { NoStreamAnswerError } from '../../tools/no-stream-answer.ts';

// The guard over a fetch of the test's own, whose bodies give what a row orders, a chunk at a pull.

const ADDRESS = 'https://service.example/v1/chat/completions';

const NO_STREAM = 'HTTP 200 with a body that is no event stream';
const EMPTY = 'HTTP 200 with an empty body';

// The size at which a body with no line of an event goes on.
const BODY_BOUND = 65_536;

const TEST_TIMEOUT_MS = 30_000;
// What the test does not control: the guard coming to its read, on a loaded machine.
const PULL_LIMIT_MS = 20_000;
// What a stop may take from its moment to the guard's rejection. The guard has no limit of its own.
const STOP_LIMIT_MS = 5_000;

const MARK = '\ufeff';
// The mark's three bytes read as three characters: written again they are six other bytes.
const TWICE_DECODED_MARK = '\u00ef\u00bb\u00bf';

const ONE_EVENT = 'data: {"a":1}\n\n';
const STREAM = `${ONE_EVENT}data: [DONE]\n\n`;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function inChunks(bytes: Uint8Array, size: number): Uint8Array[] {
  const count = Math.ceil(bytes.length / size);
  return Array.from({ length: count }, (_, at) => bytes.slice(at * size, (at + 1) * size));
}

/** Each byte as a chunk of its own. */
const byteByByte = (bytes: Uint8Array): Uint8Array[] => inChunks(bytes, 1);

/** A body that gives the chunks, one at a pull, and ends. */
function bodyOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  const left = [...chunks];
  return new ReadableStream({
    pull(controller) {
      const chunk = left.shift();
      if (chunk === undefined) controller.close();
      else controller.enqueue(chunk);
    },
  });
}

/**
 * A body that gives the chunks and then nothing, whatever its request's signal says. It is asked
 * for a chunk only when it is read, so a pull past the chunks is a read under way.
 */
function silentAfter(chunks: Uint8Array[]) {
  const seen = { isWaiting: false, cancelled: vi.fn() };
  const left = [...chunks];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = left.shift();
        if (chunk !== undefined) {
          controller.enqueue(chunk);
          return;
        }
        seen.isWaiting = true;
        return new Promise(() => {});
      },
      cancel: seen.cancelled,
    },
    { highWaterMark: 0 },
  );
  return { body, seen };
}

/** What the guard makes of an answer with the body. */
function guarded(
  body: ReadableStream<Uint8Array> | null,
  init?: RequestInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  return streamGuardedFetch(async () => new Response(body, { headers }))(ADDRESS, init);
}

async function bytesOf(answer: Response): Promise<Uint8Array> {
  return new Uint8Array(await answer.arrayBuffer());
}

/** What the promise rejects with; a promise that gives a value fails the test. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await promise.then(
    () => ({ isRejected: false, reason: undefined }),
    (reason: unknown) => ({ isRejected: true, reason }),
  );
  expect(outcome.isRejected).toBe(true);
  return outcome.reason;
}

/** The guard's own error; any other rejection fails the test. */
async function noStreamOf(promise: Promise<unknown>): Promise<NoStreamAnswerError> {
  const reason = await rejectionOf(promise);
  if (!(reason instanceof NoStreamAnswerError)) throw reason;
  return reason;
}

/** The promise's end, or a failure of the test when it takes longer than a stop may. */
async function withinStopLimit<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    const failure = new Error(`no end within ${STOP_LIMIT_MS} ms of the stop`);
    timer = setTimeout(() => reject(failure), STOP_LIMIT_MS);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

const isReading = (seen: { isWaiting: boolean }): Promise<void> =>
  vi.waitFor(() => expect(seen.isWaiting).toBe(true), { timeout: PULL_LIMIT_MS });

describe('a body that goes on', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each(['text/event-stream', 'application/json'])(
    'named %s: goes on whole, with the answer as it was, asked for as the caller asked',
    async (type) => {
      const chunks = ['data: {"a":', '1}\n\nda', 'ta: [DONE]\n\n'].map(utf8);
      const headers = { 'content-type': type, 'x-request-id': 'request-1' };
      const about = { status: 202, statusText: 'Taken', headers };
      const inner = vi.fn<typeof fetch>(async () => new Response(bodyOf(chunks), about));
      const init = { method: 'POST', body: '{}' };
      const answer = await streamGuardedFetch(inner)(ADDRESS, init);
      expect(await bytesOf(answer)).toEqual(utf8('data: {"a":1}\n\ndata: [DONE]\n\n'));
      expect(answer.status).toBe(202);
      expect(answer.statusText).toBe('Taken');
      expect(Object.fromEntries(answer.headers)).toEqual(headers);
      expect(inner).toHaveBeenCalledOnce();
      expect(inner.mock.calls[0]?.[0]).toBe(ADDRESS);
      expect(inner.mock.calls[0]?.[1]).toBe(init);
    },
  );

  test('after line breaks, a byte a chunk: goes on with every byte', async () => {
    const bytes = utf8('\n\ndata: x');
    const answer = await guarded(bodyOf(byteByByte(bytes)));
    expect(await bytesOf(answer)).toEqual(bytes);
  });

  test.each([
    ['a line of one space', ' \n'],
    ['4,096 spaces and a line break', `${' '.repeat(4_096)}\n`],
    ['two spaces and a blank line', '  \n\n'],
    ['a field of another case', 'Event: message\n'],
    ['a field of another name', 'status: 200\n'],
    ['a word and a blank line', 'ok\n\n'],
    ['a comment', ': ping\n\n'],
    ['a line of JSON', '{"error":"x"}\n'],
    ['a byte order mark', MARK],
    ['a mark decoded twice', TWICE_DECODED_MARK],
    ['both marks', `${MARK}${TWICE_DECODED_MARK}`],
    ['5,000 line breaks', '\n'.repeat(5_000)],
  ])('a stream behind %s: goes on with every byte', async (_, before) => {
    // Of one event too: a second one would be found where the first is missed.
    for (const bytes of [STREAM, ONE_EVENT].map((stream) => utf8(before + stream))) {
      for (const chunks of [[bytes], byteByByte(bytes)]) {
        const answer = await guarded(bodyOf(chunks));
        expect(await bytesOf(answer)).toEqual(bytes);
      }
    }
  });

  test.each<[string, Uint8Array[]]>([
    ['by its padding', inChunks(utf8(`${' '.repeat(70_000)}\n${STREAM}`), 1_024)],
    ['in one chunk', [utf8('x'.repeat(100 * 1_024))]],
    ['by one byte in a chunk of its own', [utf8('x'.repeat(BODY_BOUND - 1)), utf8('y')]],
  ])(
    'a body that reaches the bound with no line of an event, %s: goes on with every byte',
    async (_, chunks) => {
      const answer = await guarded(bodyOf(chunks));
      expect(await bytesOf(answer)).toEqual(new Uint8Array(Buffer.concat(chunks)));
    },
  );

  test('reaches the bound: goes on at that chunk, and the rest is left to its reader', async () => {
    const chunkOf = (index: number) => new Uint8Array(1_024).fill(index % 251);
    const reason = new Error('no more is wanted');
    const cancelled = vi.fn();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulls === 1_024) return controller.close();
          controller.enqueue(chunkOf(pulls));
          pulls++;
        },
        cancel: cancelled,
      },
      { highWaterMark: 0 },
    );
    const reader = (await guarded(body)).body?.getReader();
    expect(pulls).toBe(64);
    expect(cancelled).not.toHaveBeenCalled();
    for (let index = 0; index < 64; index++) {
      expect((await reader?.read())?.value).toEqual(chunkOf(index));
    }
    await reader?.cancel(reason);
    expect(cancelled).toHaveBeenCalledExactlyOnceWith(reason);
  });

  test("fails later: the reader gets the body's own error", async () => {
    const failure = new Error('the connection broke');
    const chunks = [utf8('data: x\n\n')];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk === undefined) controller.error(failure);
        else controller.enqueue(chunk);
      },
    });
    const answer = await guarded(body);
    expect(await rejectionOf(answer.arrayBuffer())).toBe(failure);
  });

  test('cancelled by its reader in the middle of a read: the body gets the reason', async () => {
    const reason = new Error('no more is wanted');
    const { body, seen } = silentAfter([utf8('data: x\n\n')]);
    const reader = (await guarded(body)).body?.getReader();
    expect((await reader?.read())?.value).toEqual(utf8('data: x\n\n'));
    const pending = reader?.read();
    await isReading(seen);
    await reader?.cancel(reason);
    expect(seen.cancelled).toHaveBeenCalledExactlyOnceWith(reason);
    expect(await pending).toEqual({ done: true, value: undefined });
  });
});

describe('a body that is no stream of events', { timeout: TEST_TIMEOUT_MS }, () => {
  const whole = JSON.stringify({ choices: [{ message: { content: 'the answer' } }] });

  test.each<[string, Uint8Array[] | null, string, string | undefined]>([
    ['a page', [utf8('<html>busy</html>')], NO_STREAM, '<html>busy</html>'],
    ['a text', [utf8('Service unavailable')], NO_STREAM, 'Service unavailable'],
    ['a whole answer', [utf8(whole)], NO_STREAM, whole],
    ['no bytes', [], EMPTY, undefined],
    ['no body', null, EMPTY, undefined],
    [
      'line breaks and a page, a byte a chunk',
      byteByByte(utf8('\n\n<html>')),
      NO_STREAM,
      '\n\n<html>',
    ],
    ['line breaks alone, a byte a chunk', byteByByte(utf8('\n\n')), EMPTY, undefined],
    ["a field's name cut short", byteByByte(utf8('da')), NO_STREAM, 'da'],
    ['the first byte of a byte order mark', [Uint8Array.of(0xef)], NO_STREAM, '\ufffd'],
    [
      '5,000 line breaks and a page',
      [utf8(`${'\n'.repeat(5_000)}<html>`)],
      NO_STREAM,
      `${'\n'.repeat(5_000)}<html>`,
    ],
    ['comments alone', [utf8(': ping\n\n: ping\n\n')], NO_STREAM, ': ping\n\n: ping\n\n'],
    ['an event with no data', [utf8('event: error\n\n')], NO_STREAM, 'event: error\n\n'],
    ["a field's name alone", [utf8('data')], NO_STREAM, 'data'],
    [
      'a word joined to a field',
      [utf8('Ошибкаdata: unavailable')],
      NO_STREAM,
      'Ошибкаdata: unavailable',
    ],
    ['three spaces', [utf8('   ')], EMPTY, undefined],
  ])('%s: thrown with its text', async (_, chunks, message, text) => {
    const error = await noStreamOf(guarded(chunks && bodyOf(chunks)));
    expect(error.message).toBe(message);
    expect(error.text).toBe(text);
  });

  test.each([
    ['whole', ['{"error":{"code":502,"message":"x"}}']],
    ['in two chunks', ['{"error":', '{"code":502,"message":"x"}}']],
  ])('an error named as a stream, %s: thrown as the error it tells', async (_, chunks) => {
    const headers = { 'content-type': 'text/event-stream', 'retry-after': '7' };
    const error = await noStreamOf(guarded(bodyOf(chunks.map(utf8)), undefined, headers));
    expect(error.value).toEqual({ error: { code: 502, message: 'x' } });
    expect(error.responseHeaders).toEqual(headers);
  });

  test('one byte under the bound: thrown whole', async () => {
    const text = 'x'.repeat(BODY_BOUND - 1);
    expect((await noStreamOf(guarded(bodyOf([utf8(text)])))).text).toBe(text);
  });

  test("fails at its first read: the body's own error", async () => {
    const failure = new Error('the connection broke');
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(failure),
    });
    expect(await rejectionOf(guarded(body))).toBe(failure);
  });
});

describe('a request the guard leaves alone', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each([302, 400, 500])('answered %i: the same answer, unread', async (status) => {
    const answer = new Response('{"error":{"message":"x"}}', { status });
    expect(await streamGuardedFetch(async () => answer)(ADDRESS)).toBe(answer);
    expect(answer.bodyUsed).toBe(false);
    expect(answer.body?.locked).toBe(false);
  });

  test('not answered: the error of the fetch', async () => {
    const failure = new TypeError('fetch failed');
    const failing = streamGuardedFetch(() => Promise.reject(failure));
    expect(await rejectionOf(failing(ADDRESS))).toBe(failure);
  });

  test('made with no fetch: the global one of the moment of the request', async () => {
    const guard = streamGuardedFetch(undefined);
    const replaced = vi.fn<typeof fetch>(async () => new Response('data: x\n\n'));
    try {
      vi.stubGlobal('fetch', replaced);
      expect(await (await guard(ADDRESS)).text()).toBe('data: x\n\n');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(replaced).toHaveBeenCalledOnce();
  });
});

describe('a stop', { timeout: TEST_TIMEOUT_MS }, () => {
  const REASON = new Error('stopped by the test');

  test.each<[string, Uint8Array[]]>([
    ['nothing', []],
    ['the start of a page', [utf8('<html>')]],
  ])(
    'while a body that sent %s is silent: its own reason, and the body cancelled',
    async (_, chunks) => {
      const stop = new AbortController();
      const { body, seen } = silentAfter(chunks);
      const rejection = rejectionOf(guarded(body, { signal: stop.signal }));
      await isReading(seen);
      stop.abort(REASON);
      expect(await withinStopLimit(rejection)).toBe(REASON);
      expect(seen.cancelled).toHaveBeenCalledExactlyOnceWith(REASON);
    },
  );

  test('before the request: its own reason, and the body cancelled unread', async () => {
    const { body, seen } = silentAfter([]);
    const rejection = rejectionOf(guarded(body, { signal: AbortSignal.abort(REASON) }));
    expect(await withinStopLimit(rejection)).toBe(REASON);
    expect(seen.cancelled).toHaveBeenCalledExactlyOnceWith(REASON);
    expect(seen.isWaiting).toBe(false);
  });

  test('before an answer with no body: its own reason', async () => {
    const stopped = guarded(null, { signal: AbortSignal.abort(REASON) });
    expect(await rejectionOf(stopped)).toBe(REASON);
  });

  test.each<[string, (body: ReadableStreamDefaultController<Uint8Array>) => void]>([
    ['gives the start of a stream', (body) => body.enqueue(utf8('data: x\n\n'))],
    ['fails', (body) => body.error(new Error('the connection broke'))],
  ])('at the moment the body %s: its own reason', async (_, act) => {
    const stop = new AbortController();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          act(controller);
          stop.abort(REASON);
        },
      },
      { highWaterMark: 0 },
    );
    expect(await rejectionOf(guarded(body, { signal: stop.signal }))).toBe(REASON);
  });

  test('after the answer went on: left to the body and its reader', async () => {
    const stop = new AbortController();
    const { body, seen } = silentAfter([utf8('data: x\n\n')]);
    await guarded(body, { signal: stop.signal });
    stop.abort(REASON);
    expect(seen.cancelled).not.toHaveBeenCalled();
  });

  test('by the signal the request was made with, another put into its options since', async () => {
    const stop = new AbortController();
    const { body, seen } = silentAfter([]);
    const init: RequestInit = { signal: stop.signal };
    const rejection = rejectionOf(guarded(body, init));
    init.signal = new AbortController().signal;
    await isReading(seen);
    stop.abort(REASON);
    expect(await withinStopLimit(rejection)).toBe(REASON);
  });
});
