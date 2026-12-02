import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
  MACHINE_PING_EVENT,
  machineHello,
} from '@mythori/shared/contract/machine-link.ts';
import { Elysia } from 'elysia';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { machineLinkRoutes } from '../routes.ts';
import { readFrames } from './read-frames.ts';

// Every refused hello carries it: an answer that holds it repeats what was sent.
const MARKER = 'marker-5e0b';
const HELLO = {
  programVersion: `${MARKER}-version`,
  system: `${MARKER}-system`,
  contract: MACHINE_CONTRACT,
};
const TOO_LONG = MARKER.padEnd(65, 'x');

const JSON_TYPE = 'application/json';

const invalidHellos = [
  { name: 'no program version', hello: { system: HELLO.system, contract: HELLO.contract } },
  { name: 'no system', hello: { programVersion: HELLO.programVersion, contract: HELLO.contract } },
  { name: 'no contract', hello: { programVersion: HELLO.programVersion, system: HELLO.system } },
  { name: 'a number for the program version', hello: { ...HELLO, programVersion: 7 } },
  { name: 'a number for the system', hello: { ...HELLO, system: 7 } },
  { name: 'an empty program version', hello: { ...HELLO, programVersion: '' } },
  { name: 'an empty system', hello: { ...HELLO, system: '' } },
  { name: 'a program version of 65 characters', hello: { ...HELLO, programVersion: TOO_LONG } },
  { name: 'a system of 65 characters', hello: { ...HELLO, system: TOO_LONG } },
  { name: 'the contract 0', hello: { ...HELLO, contract: 0 } },
  { name: 'the contract 1.5', hello: { ...HELLO, contract: 1.5 } },
  { name: 'the contract "1"', hello: { ...HELLO, contract: '1' } },
];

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

function postHello(body: string | null, contentType: string | null = JSON_TYPE): Promise<Response> {
  const headers = new Headers();
  if (contentType !== null) {
    headers.set('content-type', contentType);
  }
  const request = new Request(`http://localhost${MACHINE_HELLO_PATH}`, {
    method: 'POST',
    headers,
    body,
  });
  return machineLinkRoutes().handle(request);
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

describe(`POST ${MACHINE_HELLO_PATH}`, () => {
  test('a hello of the same contract is compatible', async () => {
    const response = await postHello(JSON.stringify(HELLO));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ compatible: true });
  });

  test('a hello of a newer contract is answered, not refused', async () => {
    const response = await postHello(JSON.stringify({ ...HELLO, contract: MACHINE_CONTRACT + 1 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ compatible: false, reason: 'machine_newer' });
  });

  test.each(invalidHellos)(
    'a hello with $name is refused without repeating it',
    async ({ hello }) => {
      const response = await postHello(JSON.stringify(hello));
      const text = await response.text();
      expect(response.status).toBe(422);
      expect(JSON.parse(text)).toEqual({ error: { code: 'request.invalid' } });
      expect(text).not.toContain(MARKER);
    },
  );

  test('a body that is not JSON is refused as unreadable, without repeating it', async () => {
    const response = await postHello(`{"system":"${MARKER}"`);
    const text = await response.text();
    expect(response.status).toBe(400);
    expect(JSON.parse(text)).toEqual({ error: { code: 'request.unreadable' } });
    expect(text).not.toContain(MARKER);
  });

  test.each([
    { name: 'no body', body: null, contentType: null },
    { name: 'a text body', body: MARKER, contentType: 'text/plain' },
  ])('a hello with $name is refused as invalid', async ({ body, contentType }) => {
    const response = await postHello(body, contentType);
    const text = await response.text();
    expect(response.status).toBe(422);
    expect(JSON.parse(text)).toEqual({ error: { code: 'request.invalid' } });
    expect(text).not.toContain(MARKER);
  });

  test('a hello with an extra key is answered', async () => {
    const response = await postHello(JSON.stringify({ ...HELLO, extra: MARKER }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ compatible: true });
  });

  test('a request refused outside the part keeps the answer of the app around it', async () => {
    const app = new Elysia()
      .use(machineLinkRoutes())
      .post('/elsewhere', ({ body }) => body, { body: machineHello });
    const request = new Request('http://localhost/elsewhere', {
      method: 'POST',
      headers: { 'content-type': JSON_TYPE },
      body: JSON.stringify({ ...HELLO, contract: 0 }),
    });
    const response = await app.handle(request);
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain('request.invalid');
  });
});
