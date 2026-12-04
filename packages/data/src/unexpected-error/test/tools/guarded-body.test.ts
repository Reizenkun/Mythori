import { getEventListeners } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BODY_FAILED_TEXT, BODY_READ_BEFORE_TEXT, guardedBody } from '../../tools/guarded-body.ts';
import { MARKER } from '../route-tools.ts';

/** The signal of a client that never leaves. */
const STAYS = new AbortController().signal;

const LEFT = 'the client left';

interface Seen {
  /** How many times the body was read from its source. */
  reads: number;
  cancelReasons: unknown[];
}

/**
 * A body that gives the chunks, one for each read, then fails with the error when one is given,
 * or ends. It reads its source only when asked, so its reads count what was asked of it.
 */
function bodyOf(chunks: unknown[], failure?: unknown) {
  const seen: Seen = { reads: 0, cancelReasons: [] };
  const body = new ReadableStream<unknown>(
    {
      pull: (controller) => {
        const index = seen.reads;
        seen.reads += 1;
        if (index < chunks.length) {
          controller.enqueue(chunks[index]);
        } else if (failure === undefined) {
          controller.close();
        } else {
          controller.error(failure);
        }
      },
      cancel: (reason) => {
        seen.cancelReasons.push(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return { body, seen };
}

async function readAll(stream: ReadableStream<unknown>): Promise<unknown[]> {
  const reader = stream.getReader();
  const chunks: unknown[] = [];
  for (;;) {
    const step = await reader.read();
    if (step.done) {
      return chunks;
    }
    chunks.push(step.value);
  }
}

describe('guardedBody', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a healthy body gives the same chunks, in order, as the same objects', async () => {
    const chunks = [{ n: 1 }, new Uint8Array([2]), 'three'];
    const onFail = vi.fn();
    const { body } = bodyOf(chunks);
    const read = await readAll(await guardedBody(body, onFail, STAYS));
    expect(read).toHaveLength(3);
    read.forEach((chunk, index) => {
      expect(chunk).toBe(chunks[index]);
    });
    expect(onFail).not.toHaveBeenCalled();
  });

  test('an empty body gives an empty stream', async () => {
    const onFail = vi.fn();
    const { body } = bodyOf([]);
    expect(await readAll(await guardedBody(body, onFail, STAYS))).toEqual([]);
    expect(onFail).not.toHaveBeenCalled();
  });

  test("a first read that fails rejects with the body's error, and the body is cancelled", async () => {
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
    const onFail = vi.fn();
    const error = new Error(MARKER);
    const { body } = bodyOf([], error);
    const client = new AbortController();
    await expect(guardedBody(body, onFail, client.signal)).rejects.toBe(error);
    expect(cancel).toHaveBeenCalledWith(error);
    expect(onFail).not.toHaveBeenCalled();
    expect(getEventListeners(client.signal, 'abort')).toHaveLength(0);
  });

  test("a later read that fails goes to onFail once, and the reader gets the fixed text, not the body's", async () => {
    const onFail = vi.fn();
    const error = new Error(MARKER);
    const { body } = bodyOf(['first'], error);
    const reader = (await guardedBody(body, onFail, STAYS)).getReader();
    expect(await reader.read()).toEqual({ done: false, value: 'first' });
    const failure: unknown = await reader.read().catch((thrown: unknown) => thrown);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain(BODY_FAILED_TEXT);
    expect(String(failure)).not.toContain(MARKER);
    expect(onFail.mock.calls).toEqual([[error]]);
  });

  test('a reader that cancels mid-stream cancels the body with its reason, and nothing goes to onFail', async () => {
    const onFail = vi.fn();
    const { body, seen } = bodyOf(['first', 'second', 'third']);
    const reader = (await guardedBody(body, onFail, STAYS)).getReader();
    await reader.read();
    await reader.cancel('the client left');
    expect(seen.cancelReasons).toEqual(['the client left']);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('a reader that cancels while a read is pending leaves nothing for onFail', async () => {
    const onFail = vi.fn();
    let reads = 0;
    // Gives its first chunk, then a read that never comes until the body is cancelled.
    const body = new ReadableStream<unknown>(
      {
        pull: (controller) => {
          reads += 1;
          if (reads === 1) {
            controller.enqueue('first');
            return;
          }
          return new Promise<void>(() => undefined);
        },
      },
      { highWaterMark: 0 },
    );
    const reader = (await guardedBody(body, onFail, STAYS)).getReader();
    await reader.read();
    const pending = reader.read();
    await nextTurn();
    await reader.cancel('the client left');
    expect(await pending).toEqual({ done: true, value: undefined });
    await nextTurn();
    expect(onFail).not.toHaveBeenCalled();
  });

  test('a body whose cancel throws sends that error to onFail once', async () => {
    const onFail = vi.fn();
    const cancelError = new Error('the source would not stop');
    const body = new ReadableStream<unknown>(
      {
        pull: (controller) => {
          controller.enqueue('chunk');
        },
        cancel: () => {
          throw cancelError;
        },
      },
      { highWaterMark: 0 },
    );
    const reader = (await guardedBody(body, onFail, STAYS)).getReader();
    await reader.read();
    await reader.cancel('the client left');
    expect(onFail.mock.calls).toEqual([[cancelError]]);
  });

  test('a stream that is locked and was not read rejects with its own TypeError', async () => {
    const { body } = bodyOf(['first']);
    body.getReader();
    await expect(guardedBody(body, vi.fn(), STAYS)).rejects.toBeInstanceOf(TypeError);
  });

  test('the body is read once for each chunk the reader asks for, never ahead of it', async () => {
    const { body, seen } = bodyOf(['a', 'b', 'c']);
    const reader = (await guardedBody(body, vi.fn(), STAYS)).getReader();
    expect(seen.reads).toBe(1);
    expect(await reader.read()).toEqual({ done: false, value: 'a' });
    await nextTurn();
    expect(seen.reads).toBe(1);
    expect(await reader.read()).toEqual({ done: false, value: 'b' });
    await nextTurn();
    expect(seen.reads).toBe(2);
  });
});

/** A body with one chunk read and its reader let go; its cancel is the one given. */
async function readBeforeWith(
  cancel: (reason: unknown) => void | PromiseLike<void>,
): Promise<ReadableStream<unknown>> {
  const body = new ReadableStream<unknown>(
    {
      pull: (controller) => {
        controller.enqueue('chunk');
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  const reader = body.getReader();
  await reader.read();
  reader.releaseLock();
  return body;
}

const STILL_PENDING = 'the guard was still pending after a few turns of the event loop';

/** What the guard rejected with, or resolved to, within a few turns of the event loop. */
async function outcomeWithinTurns(guarded: Promise<unknown>): Promise<unknown> {
  const turnsPassed = async (): Promise<string> => {
    for (let turn = 0; turn < 3; turn += 1) {
      await nextTurn();
    }
    return STILL_PENDING;
  };
  return Promise.race([guarded.catch((error: unknown) => error), turnsPassed()]);
}

describe('guardedBody: a body read before it came', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('one with a chunk read and its reader let go rejects with the fixed text; the body is cancelled and not read again', async () => {
    const onFail = vi.fn();
    const { body, seen } = bodyOf(['first', 'second']);
    const reader = body.getReader();
    await reader.read();
    reader.releaseLock();
    await expect(guardedBody(body, onFail, STAYS)).rejects.toThrow(BODY_READ_BEFORE_TEXT);
    expect(seen.cancelReasons).toHaveLength(1);
    expect(seen.reads).toBe(1);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('one read to its end and let go rejects with the fixed text', async () => {
    const onFail = vi.fn();
    const { body } = bodyOf(['first']);
    const reader = body.getReader();
    expect(await reader.read()).toEqual({ done: false, value: 'first' });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
    await expect(guardedBody(body, onFail, STAYS)).rejects.toThrow(BODY_READ_BEFORE_TEXT);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('one cancelled before rejects with the fixed text', async () => {
    const onFail = vi.fn();
    const { body } = bodyOf(['first']);
    await body.cancel('cancelled before');
    await expect(guardedBody(body, onFail, STAYS)).rejects.toThrow(BODY_READ_BEFORE_TEXT);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('one with a chunk read and its reader still held rejects with the fixed text; no cancel is tried', async () => {
    const readerCancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
    const streamCancel = vi.spyOn(ReadableStream.prototype, 'cancel');
    const onFail = vi.fn();
    const { body, seen } = bodyOf(['first', 'second']);
    await body.getReader().read();
    await expect(guardedBody(body, onFail, STAYS)).rejects.toThrow(BODY_READ_BEFORE_TEXT);
    expect(readerCancel).not.toHaveBeenCalled();
    expect(streamCancel).not.toHaveBeenCalled();
    expect(seen.cancelReasons).toEqual([]);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('one let go whose cancel never settles rejects with the fixed text all the same; the cancel is started', async () => {
    const onFail = vi.fn();
    const reasons: unknown[] = [];
    const body = await readBeforeWith((reason) => {
      reasons.push(reason);
      return new Promise<void>(() => undefined);
    });
    const outcome = await outcomeWithinTurns(guardedBody(body, onFail, STAYS));
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toContain(BODY_READ_BEFORE_TEXT);
    expect(reasons).toHaveLength(1);
    expect(onFail).not.toHaveBeenCalled();
  });

  test("one let go whose cancel fails rejects with the fixed text, and the cancel's error goes to onFail once", async () => {
    const onFail = vi.fn();
    const cancelError = new Error('the source would not stop');
    const body = await readBeforeWith(() => {
      throw cancelError;
    });
    await expect(guardedBody(body, onFail, STAYS)).rejects.toThrow(BODY_READ_BEFORE_TEXT);
    // The cancel is started, not awaited: its failure may come after the guard has rejected.
    await nextTurn();
    expect(onFail.mock.calls).toEqual([[cancelError]]);
  });

  test('the body of Response.json, never read, is guarded as before', async () => {
    const onFail = vi.fn();
    const body = Response.json({ saved: true }).body;
    if (body === null) {
      throw new Error('Response.json gave no body');
    }
    const guarded = await guardedBody(body, onFail, STAYS);
    expect(await new Response(guarded).json()).toEqual({ saved: true });
    expect(onFail).not.toHaveBeenCalled();
  });
});

/** A body whose first read never comes back; its cancel is the one given. */
function stalledBody(cancel: (reason: unknown) => void): ReadableStream<unknown> {
  return new ReadableStream<unknown>(
    { pull: () => new Promise<void>(() => undefined), cancel },
    { highWaterMark: 0 },
  );
}

type Moment = 'before the call' | 'during the first read';

/** The guard of a body whose client leaves at the moment given. */
async function leftAt(
  moment: Moment,
  body: ReadableStream<unknown>,
  onFail: (error: unknown) => void,
): Promise<ReadableStream<unknown>> {
  const client = new AbortController();
  if (moment === 'before the call') {
    client.abort(LEFT);
    return guardedBody(body, onFail, client.signal);
  }
  const guarded = guardedBody(body, onFail, client.signal);
  await nextTurn();
  client.abort(LEFT);
  return guarded;
}

// A guard that waits on a body for good would hold the test until vitest's own limit, with no word.
const GUARD_LIMIT_MS = 1_000;

function guardWithin<Value>(guarded: Promise<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`the guard did not resolve within ${GUARD_LIMIT_MS} ms`));
    }, GUARD_LIMIT_MS);
    guarded.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, reject);
  });
}

describe('guardedBody: a client that leaves before the first chunk', () => {
  test('one that has left already gets an empty stream; the body is cancelled, never read', async () => {
    const onFail = vi.fn();
    const client = new AbortController();
    client.abort(LEFT);
    const { body, seen } = bodyOf(['first']);
    expect(await readAll(await guardedBody(body, onFail, client.signal))).toEqual([]);
    expect(seen.cancelReasons).toEqual([LEFT]);
    expect(seen.reads).toBe(0);
    expect(onFail).not.toHaveBeenCalled();
  });

  test('one that leaves during the first read gets an empty stream, and the body is cancelled', async () => {
    const onFail = vi.fn();
    const client = new AbortController();
    const reasons: unknown[] = [];
    const body = stalledBody((reason) => {
      reasons.push(reason);
    });
    const guarded = guardedBody(body, onFail, client.signal);
    await nextTurn();
    client.abort(LEFT);
    expect(await readAll(await guarded)).toEqual([]);
    expect(reasons).toEqual([LEFT]);
    expect(onFail).not.toHaveBeenCalled();
    expect(getEventListeners(client.signal, 'abort')).toHaveLength(0);
  });

  test('one that leaves during a first read that then rejects gets an empty stream, and nothing fails', async () => {
    const onFail = vi.fn();
    const client = new AbortController();
    const { promise: read, reject: failRead } = Promise.withResolvers<never>();
    // A standard stream ends a pending read once it is cancelled; a body of another kind may
    // reject it instead, as this reader does.
    const reader = { read: () => read, cancel: async () => undefined };
    const body = { getReader: () => reader } as unknown as ReadableStream<unknown>;
    const guarded = guardedBody(body, onFail, client.signal);
    await nextTurn();
    client.abort(LEFT);
    failRead(new Error(MARKER));
    expect(await readAll(await guarded)).toEqual([]);
    expect(onFail).not.toHaveBeenCalled();
  });

  test.each<[Moment]>([['before the call'], ['during the first read']])(
    'one that leaves %s while the body cannot be cancelled sends that error to onFail once',
    async (moment) => {
      const onFail = vi.fn();
      const cancelError = new Error('the source would not stop');
      const body = stalledBody(() => {
        throw cancelError;
      });
      expect(await readAll(await leftAt(moment, body, onFail))).toEqual([]);
      // The cancel is started, not awaited: its failure may come after the guard has resolved.
      await nextTurn();
      expect(onFail.mock.calls).toEqual([[cancelError]]);
    },
  );

  test.each<[Moment]>([['before the call'], ['during the first read']])(
    'one that leaves %s gets an empty stream although the body never finishes its cancel',
    async (moment) => {
      const onFail = vi.fn();
      const body = stalledBody(() => new Promise<void>(() => undefined));
      expect(await readAll(await guardWithin(leftAt(moment, body, onFail)))).toEqual([]);
      expect(onFail).not.toHaveBeenCalled();
    },
  );

  test('one that leaves after the first chunk was handed over is no longer heard by the guard', async () => {
    const onFail = vi.fn();
    const client = new AbortController();
    const { body, seen } = bodyOf(['first', 'second']);
    const guarded = await guardedBody(body, onFail, client.signal);
    expect(getEventListeners(client.signal, 'abort')).toHaveLength(0);
    client.abort(LEFT);
    await nextTurn();
    expect(seen.cancelReasons).toEqual([]);
    expect(await readAll(guarded)).toEqual(['first', 'second']);
    expect(onFail).not.toHaveBeenCalled();
  });
});
