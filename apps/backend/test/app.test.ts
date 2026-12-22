import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
} from '@mythori/shared/contract/machine-link.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { t } from 'elysia';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../src/app.ts';
import { listenLoopback } from '../src/system/listen.ts';
import type { ListeningServer, LocalAddress } from '../src/types/launch.ts';
import { openEventStream } from './event-stream.ts';
import { readyBacking } from './location/fake-data.ts';

const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const HELLO = JSON.stringify({
  programVersion: '0.0.0',
  system: 'windows-x64',
  contract: MACHINE_CONTRACT,
});
// Sent in a refused hello: an answer that holds it repeats what was sent.
const MARKER = 'marker-3f8a';

// Shaped like a service's key, so an answer that sends it back shows.
const SERVICE_KEY = 'sk-test-0123456789abcdefghijkl';

// A body whose name is not text, so it fails the probe route's schema.
const REJECTED_BODY = JSON.stringify({ key: SERVICE_KEY, name: 5 });

// A request on the loopback address to a server in this process.
const ANSWER_LIMIT_MS = 30_000;
// The listener cuts its connections and closes at once; the limit ends a close that waits for a
// stream to end by itself.
const CLOSE_LIMIT_MS = 5_000;
const CLOSE_TEST_LIMIT_MS = ANSWER_LIMIT_MS + 2 * CLOSE_LIMIT_MS + 30_000;

/** Resolves when a TCP connection to the port opens, rejects with the reason it could not. */
function connectTo(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve();
    });
    socket.once('error', reject);
  });
}

async function startApp(): Promise<{ local: LocalAddress; server: ListeningServer }> {
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
  // The probe stands for a part's routes, which here have no database behind them. Its schema
  // names the key: Elysia's own answer leaves out a field the schema does not name.
  const app = buildApp(local, readyBacking()).post('/api/probe', () => ({ status: 'ok' }), {
    body: t.Object({ key: t.String(), name: t.String() }),
  });
  const server = await listenLoopback(app, escapedErrorAnswer(local));
  local.port = server.port;
  return { local, server };
}

describe('the app on a real port', () => {
  let server: ListeningServer;
  let base: string;

  beforeAll(async () => {
    ({ server } = await startApp());
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  test('answers the health route to a request with the token', async () => {
    const answer = await fetch(`${base}/api/health`, {
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, origin: WINDOW_ORIGIN },
    });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
    expect(await answer.json()).toEqual({ status: 'ok' });
  });

  test('refuses a request without the token', async () => {
    const answer = await fetch(`${base}/api/health`);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });

  test('answers a preflight from the window', async () => {
    const answer = await fetch(`${base}/api/health`, {
      method: 'OPTIONS',
      headers: {
        origin: WINDOW_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': LAUNCH_TOKEN_HEADER,
      },
    });
    expect(answer.status).toBe(204);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
    expect(answer.headers.get('access-control-allow-headers')).toBe(LAUNCH_TOKEN_HEADER);
  });

  test("answers the machine's hello to a request with the token", async () => {
    const answer = await fetch(`${base}${MACHINE_HELLO_PATH}`, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: HELLO,
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ compatible: true });
  });

  test("refuses the machine's hello without the token", async () => {
    const answer = await fetch(`${base}${MACHINE_HELLO_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: HELLO,
    });
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });

  // The app's answer to a rejected request covers the machine's routes too: Elysia's own would
  // repeat what was sent.
  test('refuses a malformed hello without repeating it', async () => {
    const answer = await fetch(`${base}${MACHINE_HELLO_PATH}`, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ programVersion: MARKER, system: MARKER, contract: 0 }),
    });
    const text = await answer.text();
    expect(answer.status).toBe(422);
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'request.invalid', on: 'body' } });
    expect(text).not.toContain(MARKER);
  });

  test("refuses the machine's event stream without the token", async () => {
    const answer = await fetch(`${base}${MACHINE_EVENTS_PATH}`);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });

  test('answers a body that fails its schema with 422 and the window header, without the body', async () => {
    const answer = await fetch(`${base}/api/probe`, {
      method: 'POST',
      headers: {
        [LAUNCH_TOKEN_HEADER]: TOKEN,
        origin: WINDOW_ORIGIN,
        'content-type': 'application/json',
      },
      body: REJECTED_BODY,
    });
    expect(answer.status).toBe(422);
    expect(answer.headers.get('access-control-allow-origin')).toBe(WINDOW_ORIGIN);
    expect(await answer.text()).not.toContain(SERVICE_KEY);
  });

  test('refuses a request without the token before its body is checked', async () => {
    const answer = await fetch(`${base}/api/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: REJECTED_BODY,
    });
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: { code: 'auth.token_invalid' } });
  });

  test('answers 404 to an unknown path with the token', async () => {
    const answer = await fetch(`${base}/api/none`, { headers: { [LAUNCH_TOKEN_HEADER]: TOKEN } });
    expect(answer.status).toBe(404);
  });

  test('accepts a connection on the port it reports', async () => {
    expect(server.port).toBeGreaterThan(0);
    await expect(connectTo(server.port)).resolves.toBeUndefined();
  });
});

describe('closing the server', () => {
  test('stops accepting connections on its port', async () => {
    const { server } = await startApp();
    await server.close();
    await expect(connectTo(server.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  test('cuts an event stream that is open', { timeout: CLOSE_TEST_LIMIT_MS }, async () => {
    const { server } = await startApp();
    let isCloseAsked = false;
    // The test closes its server only after the stream is open: a failure before that would leave
    // it listening. A hook and no `finally`, so that a close that fails too is shown beside the
    // test's own failure and does not replace it.
    onTestFinished(async () => {
      if (isCloseAsked) {
        return;
      }
      const closing = server.close().then(() => 'closed');
      const limit = delay(CLOSE_LIMIT_MS, 'limit', { ref: false });
      if ((await Promise.race([closing, limit])) === 'limit') {
        throw new Error(`the server did not close within ${CLOSE_LIMIT_MS} ms after the test`);
      }
    }, 2 * CLOSE_LIMIT_MS);
    const stream = await openEventStream(server.port, TOKEN, ANSWER_LIMIT_MS);
    try {
      expect(stream.status).toBe(200);
      expect(stream.isClosed()).toBe(false);
      isCloseAsked = true;
      const closing = server.close().then(() => 'closed');
      const limit = delay(CLOSE_LIMIT_MS, 'not closed in time', { ref: false });
      expect(await Promise.race([closing, limit])).toBe('closed');
      await stream.closedWithin(CLOSE_LIMIT_MS);
    } finally {
      stream.drop();
    }
  });
});
