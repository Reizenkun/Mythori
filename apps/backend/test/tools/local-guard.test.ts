import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { describe, expect, test } from 'vitest';
import { buildApp } from '../../src/app.ts';
import type { LocalAddress, RefusalCode } from '../../src/types/launch.ts';
import { readyBacking } from '../location/fake-data.ts';

const TOKEN = 'a'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
// Any port: the app answers these requests in process and never listens on it.
const PORT = 47_321;
const LOCAL_HOST = `127.0.0.1:${PORT}`;

const WITH_TOKEN = { [LAUNCH_TOKEN_HEADER]: TOKEN };
const FROM_WINDOW = { origin: WINDOW_ORIGIN };
const WINDOW_CORS = { 'access-control-allow-origin': WINDOW_ORIGIN, vary: 'origin' };
const NO_CORS = { 'access-control-allow-origin': null, vary: null };

interface Row {
  name: string;
  method: string;
  path: string;
  /** Sent besides Host, which is the local address unless the row gives its own. */
  headers: Record<string, string>;
  status: number;
  /** The code of a refusal; null when the guard lets the request through. */
  code: RefusalCode | null;
  /** Headers the answer must hold, or lack where the value is null. */
  answerHeaders: Record<string, string | null>;
}

const ROWS: Row[] = [
  {
    name: 'token, no origin',
    method: 'GET',
    path: '/api/health',
    headers: WITH_TOKEN,
    status: 200,
    code: null,
    answerHeaders: NO_CORS,
  },
  {
    name: 'no token',
    method: 'GET',
    path: '/api/health',
    headers: {},
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
  {
    name: 'wrong token of the same length',
    method: 'GET',
    path: '/api/health',
    headers: { [LAUNCH_TOKEN_HEADER]: 'b'.repeat(64) },
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
  {
    name: 'wrong token, shorter',
    method: 'GET',
    path: '/api/health',
    headers: { [LAUNCH_TOKEN_HEADER]: 'a' },
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
  {
    name: 'empty token',
    method: 'GET',
    path: '/api/health',
    headers: { [LAUNCH_TOKEN_HEADER]: '' },
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and the window origin',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, ...FROM_WINDOW },
    status: 200,
    code: null,
    answerHeaders: WINDOW_CORS,
  },
  {
    name: 'no token and the window origin',
    method: 'GET',
    path: '/api/health',
    headers: FROM_WINDOW,
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: WINDOW_CORS,
  },
  {
    name: 'token and another origin',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, origin: 'http://evil.example' },
    status: 403,
    code: 'auth.origin_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and the origin null',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, origin: 'null' },
    status: 403,
    code: 'auth.origin_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and the window origin in other case',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, origin: WINDOW_ORIGIN.toUpperCase() },
    status: 403,
    code: 'auth.origin_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and the host localhost',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, host: `localhost:${PORT}` },
    status: 403,
    code: 'auth.host_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and another port in the host',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, host: '127.0.0.1:1' },
    status: 403,
    code: 'auth.host_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'token and a foreign host',
    method: 'GET',
    path: '/api/health',
    headers: { ...WITH_TOKEN, host: 'evil.example' },
    status: 403,
    code: 'auth.host_forbidden',
    answerHeaders: NO_CORS,
  },
  {
    name: 'preflight from the window',
    method: 'OPTIONS',
    path: '/api/health',
    headers: {
      ...FROM_WINDOW,
      'access-control-request-method': 'GET',
      'access-control-request-headers': `${LAUNCH_TOKEN_HEADER},last-event-id`,
    },
    status: 204,
    code: null,
    answerHeaders: {
      ...WINDOW_CORS,
      'access-control-allow-methods': 'GET',
      'access-control-allow-headers': `${LAUNCH_TOKEN_HEADER},last-event-id`,
      'access-control-max-age': '7200',
    },
  },
  {
    name: 'preflight from another origin',
    method: 'OPTIONS',
    path: '/api/health',
    headers: { origin: 'http://evil.example', 'access-control-request-method': 'GET' },
    status: 403,
    code: 'auth.origin_forbidden',
    answerHeaders: { ...NO_CORS, 'access-control-allow-methods': null },
  },
  {
    name: 'OPTIONS without an origin or a token',
    method: 'OPTIONS',
    path: '/api/health',
    headers: {},
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: { ...NO_CORS, 'access-control-allow-methods': null },
  },
  {
    name: 'unknown path with the token',
    method: 'GET',
    path: '/api/none',
    headers: WITH_TOKEN,
    status: 404,
    code: null,
    answerHeaders: NO_CORS,
  },
  {
    name: 'unknown path without the token',
    method: 'GET',
    path: '/api/none',
    headers: {},
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
  {
    name: 'a route that makes its own answer, with the token and the window origin',
    method: 'GET',
    path: '/api/stream',
    headers: { ...WITH_TOKEN, ...FROM_WINDOW },
    status: 200,
    code: null,
    answerHeaders: { ...WINDOW_CORS, 'content-type': 'text/event-stream' },
  },
  {
    name: 'token in the query only',
    method: 'GET',
    path: `/api/health?token=${TOKEN}`,
    headers: {},
    status: 401,
    code: 'auth.token_invalid',
    answerHeaders: NO_CORS,
  },
];

function guardedApp() {
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: PORT };
  // An event stream answers with a Response of its own; the guard's headers must still reach it.
  return buildApp(local, readyBacking()).get(
    '/api/stream',
    () => new Response('data: x\n\n', { headers: { 'content-type': 'text/event-stream' } }),
  );
}

describe('the guard of the local address', () => {
  const app = guardedApp();

  test.each(ROWS)('$name', async (row) => {
    const headers = { host: LOCAL_HOST, ...row.headers };
    const request = new Request(`http://${LOCAL_HOST}${row.path}`, { method: row.method, headers });
    const answer = await app.handle(request);
    expect(answer.status).toBe(row.status);
    for (const [name, value] of Object.entries(row.answerHeaders)) {
      expect(answer.headers.get(name), name).toBe(value);
    }
    if (row.code !== null) {
      expect(await answer.json()).toEqual({ error: { code: row.code } });
    }
  });
});
