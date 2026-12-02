import { MACHINE_EVENTS_PATH, MACHINE_PING_EVENT } from '@mythori/shared/contract/machine-link.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { machineLinkRoutes } from '../routes.ts';
import { readFrames } from './read-frames.ts';

// A macrotask runs after every promise reaction queued so far. setImmediate is not among the
// faked timers.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function open() {
  const controller = new AbortController();
  const request = new Request(`http://localhost${MACHINE_EVENTS_PATH}`, {
    signal: controller.signal,
  });
  const response = await machineLinkRoutes().handle(request);
  return { response, frames: readFrames(response), close: () => controller.abort() };
}

afterEach(() => {
  vi.useRealTimers();
});

describe(`GET ${MACHINE_EVENTS_PATH}`, () => {
  test('answers as an event stream whose first frame is a ping with its time', async () => {
    const client = await open();
    expect(client.response.status).toBe(200);
    expect(client.response.headers.get('content-type')).toBe('text/event-stream');
    const frames = await client.frames.until((read) => read.length >= 1);
    expect(frames[0]?.split('\n')).toEqual([
      `event: ${MACHINE_PING_EVENT}`,
      expect.stringMatching(/^data: \d+$/),
    ]);
    client.close();
  });

  test('an abort of the request ends the body', async () => {
    const client = await open();
    await client.frames.until((read) => read.length >= 1);
    client.close();
    await expect(client.frames.toEnd()).resolves.toHaveLength(1);
  });

  // Elysia closes the body on the abort by itself, so only the timer shows whether the stream
  // heard the abort too.
  test('an abort of the request stops the wait for the next ping', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const client = await open();
    await client.frames.until((read) => read.length >= 1);
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    client.close();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });
});
