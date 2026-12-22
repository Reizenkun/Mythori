import { once } from 'node:events';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { LOOPBACK_HOST } from '../../src/system/listen.ts';
import type { EchoMode, EchoRequest, EchoService } from './types/echo-service.ts';

// A stand-in for a model service that writes the key it was sent back into its refusal in three
// forms: as a JSON string, as it is, and percent-encoded.

/** The words of a refusal whose mode gives none. */
export const REFUSED = 'refused';

const KEY_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key'] as const;
const BEARER = 'Bearer ';
const NO_KEY = 'NO KEY HEADER';
const MODELS_PATH = '/v1/models';
const MODELS = '{"object":"list","data":[{"id":"model-a"}]}';
const NOT_FOUND = '{"error":{"message":"not found"}}';
const CLOSE_LIMIT_MS = 10_000;

interface EchoAnswer {
  status: number;
  location?: string;
  body: string;
}

/** Starts an echo service on a free port of the loopback address. */
export async function startEchoService(): Promise<EchoService> {
  const server = createServer((request, response) => {
    answer(service, request, response);
  });
  const service: EchoService = {
    baseUrl: '',
    requests: [],
    mode: { kind: 'models' },
    close: () => closed(server),
  };
  server.listen(0, LOOPBACK_HOST);
  await once(server, 'listening');
  // A server listening on a TCP port always gives its address as an object.
  const { port } = server.address() as AddressInfo;
  service.baseUrl = `http://${LOOPBACK_HOST}:${port}/v1`;
  return service;
}

function answer(service: EchoService, request: IncomingMessage, response: ServerResponse): void {
  const { mode } = service;
  const { method = '', url: path = '' } = request;
  const sent = keyOf(request.headers);
  const given = answerOf(mode, `${method} ${path}`, sent.key);
  const wasEchoed = given !== null && sent.key !== null && given.body.includes(sent.key);
  service.requests.push({ mode: mode.kind, method, path, ...sent, wasEchoed });
  if (given === null) {
    request.socket.destroy();
    return;
  }
  const { status, location, body } = given;
  response.writeHead(status, {
    'content-type': 'application/json',
    ...(location === undefined ? {} : { location }),
  });
  response.end(body);
}

function keyOf(headers: IncomingHttpHeaders): Pick<EchoRequest, 'header' | 'key'> {
  const header = KEY_HEADERS.find((name) => headers[name] !== undefined) ?? null;
  if (header === null) {
    return { header, key: null };
  }
  const value = String(headers[header]);
  return { header, key: value.startsWith(BEARER) ? value.slice(BEARER.length) : value };
}

/** The answer of the mode, or null when it gives none and hangs up. */
function answerOf(mode: EchoMode, asked: string, key: string | null): EchoAnswer | null {
  switch (mode.kind) {
    case 'fail':
      return { status: mode.status, body: refusalOf(mode.words ?? REFUSED, key ?? NO_KEY) };
    case 'redirect':
      return { status: 302, location: mode.to, body: '' };
    case 'models': {
      const isList = asked.split('?')[0] === `GET ${MODELS_PATH}`;
      return isList ? { status: 200, body: MODELS } : { status: 404, body: NOT_FOUND };
    }
    case 'hang-up':
      return null;
  }
}

function refusalOf(words: string, value: string): string {
  const error = { error: { message: `${words}: ${value}` } };
  return [JSON.stringify(error), value, encodeURIComponent(value)].join('\n');
}

function closed(server: Server): Promise<void> {
  if (!server.listening) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`an echo service did not close in ${CLOSE_LIMIT_MS} ms`));
    }, CLOSE_LIMIT_MS);
    server.close((error) => {
      clearTimeout(timer);
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    });
    // After close(), not before: a connection taken between the two would hold the close.
    server.closeAllConnections();
  });
}
