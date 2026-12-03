import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BODY_FAILED_TEXT, guardedBody } from '../../tools/guarded-body.ts';
import { MARKER } from '../route-tools.ts';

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
    const read = await readAll(await guardedBody(body, onFail));
    expect(read).toHaveLength(3);
    read.forEach((chunk, index) => {
      expect(chunk).toBe(chunks[index]);
    });
    expect(onFail).not.toHaveBeenCalled();
  });

  test('an empty body gives an empty stream', async () => {
    const onFail = vi.fn();
    const { body } = bodyOf([]);
    expect(await readAll(await guardedBody(body, onFail))).toEqual([]);
    expect(onFail).not.toHaveBeenCalled();
  });

  test("a first read that fails rejects with the body's error, and the body is cancelled", async () => {
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
    const onFail = vi.fn();
    const error = new Error(MARKER);
    const { body } = bodyOf([], error);
    await expect(guardedBody(body, onFail)).rejects.toBe(error);
    expect(cancel).toHaveBeenCalledWith(error);
    expect(onFail).not.toHaveBeenCalled();
  });

  test("a later read that fails goes to onFail once, and the reader gets the fixed text, not the body's", async () => {
    const onFail = vi.fn();
    const error = new Error(MARKER);
    const { body } = bodyOf(['first'], error);
    const reader = (await guardedBody(body, onFail)).getReader();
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
    const reader = (await guardedBody(body, onFail)).getReader();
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
    const reader = (await guardedBody(body, onFail)).getReader();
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
    const reader = (await guardedBody(body, onFail)).getReader();
    await reader.read();
    await reader.cancel('the client left');
    expect(onFail.mock.calls).toEqual([[cancelError]]);
  });

  test('a locked body rejects', async () => {
    const { body } = bodyOf(['first']);
    body.getReader();
    await expect(guardedBody(body, vi.fn())).rejects.toBeInstanceOf(TypeError);
  });

  test('the body is read once for each chunk the reader asks for, never ahead of it', async () => {
    const { body, seen } = bodyOf(['a', 'b', 'c']);
    const reader = (await guardedBody(body, vi.fn())).getReader();
    expect(seen.reads).toBe(1);
    expect(await reader.read()).toEqual({ done: false, value: 'a' });
    await nextTurn();
    expect(seen.reads).toBe(1);
    expect(await reader.read()).toEqual({ done: false, value: 'b' });
    await nextTurn();
    expect(seen.reads).toBe(2);
  });
});
