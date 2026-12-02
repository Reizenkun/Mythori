import { connect } from 'node:net';
import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
} from '@mythori/shared/contract/machine-link.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/launch-token.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { listenLoopback } from '../src/listen.ts';
import type { ListeningServer, LocalAddress } from '../src/types/launch.ts';

const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const HELLO = JSON.stringify({
  programVersion: '0.0.0',
  system: 'windows-x64',
  contract: MACHINE_CONTRACT,
});
// Sent in a refused hello: an answer that holds it repeats what was sent.
const MARKER = 'marker-3f8a';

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
  const server = await listenLoopback(buildApp(local));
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

  // The part's own answer to a rejected request must hold inside the app too: Elysia's would
  // repeat what was sent.
  test('refuses a malformed hello with its code alone', async () => {
    const answer = await fetch(`${base}${MACHINE_HELLO_PATH}`, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ programVersion: MARKER, system: MARKER, contract: 0 }),
    });
    const text = await answer.text();
    expect(answer.status).toBe(422);
    expect(JSON.parse(text)).toEqual({ error: { code: 'request.invalid' } });
    expect(text).not.toContain(MARKER);
  });

  test("refuses the machine's event stream without the token", async () => {
    const answer = await fetch(`${base}${MACHINE_EVENTS_PATH}`);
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
});
