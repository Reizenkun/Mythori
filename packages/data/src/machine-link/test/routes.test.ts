import { MACHINE_EVENTS_PATH, MACHINE_PING_EVENT } from '@mythori/shared/contract/machine-link.ts';
import { describe, expect, test } from 'vitest';
import { machineLinkRoutes } from '../routes.ts';
import { readFrames } from './read-frames.ts';

async function open() {
  const controller = new AbortController();
  const request = new Request(`http://localhost${MACHINE_EVENTS_PATH}`, {
    signal: controller.signal,
  });
  const response = await machineLinkRoutes().handle(request);
  return { response, frames: readFrames(response), close: () => controller.abort() };
}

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
});
