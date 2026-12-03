import { getEventListeners } from 'node:events';
import { MACHINE_PING_MS } from '@mythori/shared/contract/machine-link.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { pingFrames } from '../../tools/stream.ts';

// The values a reader of the generator has taken so far, read as they come.
function collect(signal: AbortSignal) {
  const values: number[] = [];
  const done = (async () => {
    for await (const at of pingFrames(signal)) {
      values.push(at);
    }
  })();
  return { values, done };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('pingFrames', () => {
  test('gives the first value at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const before = Date.now();
    const pings = pingFrames(new AbortController().signal);
    const first = await pings.next();
    expect(first.done).toBe(false);
    expect(first.value).toBeGreaterThanOrEqual(before);
    expect(first.value).toBeLessThanOrEqual(Date.now());
    await pings.return(undefined);
  });

  test('gives one more value each period and none before it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const pings = collect(controller.signal);
    await vi.advanceTimersByTimeAsync(MACHINE_PING_MS - 1);
    expect(pings.values).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pings.values).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(MACHINE_PING_MS - 1);
    expect(pings.values).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(pings.values).toHaveLength(3);
    // Each wait took its listener away: only the current one is left.
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    controller.abort();
    await pings.done;
  });

  test('an abort while it waits ends it and leaves no timer and no listener', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const pings = pingFrames(controller.signal);
    await pings.next();
    const waiting = pings.next();
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    const result = await waiting;
    expect(result.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('an abort while a value is with the reader ends it at the next read, without a wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const pings = pingFrames(controller.signal);
    await pings.next();
    controller.abort();
    const result = await pings.next();
    expect(result.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a signal aborted before the start ends it without a value', async () => {
    const pings = pingFrames(AbortSignal.abort());
    const result = await pings.next();
    expect(result.done).toBe(true);
  });
});
