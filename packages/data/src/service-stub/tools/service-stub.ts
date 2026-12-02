import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServiceStub, ServiceStubSetup, StubRequest } from '../types/service-stub.ts';

const LOOPBACK_HOST = '127.0.0.1';
const MODEL_LIST_PATH = '/v1/models';
const KEY_PATH = '/v1/key';

interface StubAnswer {
  status: number;
  body: unknown;
}

/** A model service on a free port of 127.0.0.1 that lists the setup's models, for tests. */
export function startServiceStub(setup: ServiceStubSetup): Promise<ServiceStub> {
  const requests: StubRequest[] = [];
  const server = createServer((request, response) => {
    const stubRequest = stubRequestOf(request);
    requests.push(stubRequest);
    const answer = answerTo(stubRequest, setup);
    response.writeHead(answer.status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(answer.body));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: 0, host: LOOPBACK_HOST }, () => {
      server.off('error', reject);
      // A server listening on a TCP port always gives its address as an object.
      const { port } = server.address() as AddressInfo;
      resolve({ baseUrl: `http://${LOOPBACK_HOST}:${port}/v1`, requests, close: closerOf(server) });
    });
  });
}

function stubRequestOf(request: IncomingMessage): StubRequest {
  return {
    method: request.method ?? '',
    path: request.url ?? '',
    authorization: request.headers.authorization ?? null,
  };
}

function isKeyRejected(request: StubRequest, setup: ServiceStubSetup): boolean {
  return setup.apiKey !== null && request.authorization !== `Bearer ${setup.apiKey}`;
}

function answerTo(request: StubRequest, setup: ServiceStubSetup): StubAnswer {
  const pathname = new URL(request.path, `http://${LOOPBACK_HOST}`).pathname;
  const isGet = request.method === 'GET';
  const isKeyRequest = isGet && pathname === KEY_PATH;
  const isModelList = isGet && pathname === MODEL_LIST_PATH;
  if (!isKeyRequest && !isModelList) {
    return { status: 404, body: { error: { message: 'not found' } } };
  }
  const isPublicList = isModelList && setup.isListPublic === true;
  if (!isPublicList && isKeyRejected(request, setup)) {
    return { status: 401, body: { error: { message: 'invalid api key' } } };
  }
  if (isKeyRequest) {
    return { status: 200, body: { data: { label: 'stub' } } };
  }
  return { status: 200, body: { object: 'list', data: setup.models } };
}

// The first close is shared: a second call gets its result instead of failing on a stopped server.
function closerOf(server: Server): () => Promise<void> {
  let closing: Promise<void> | undefined;
  return () => {
    if (closing === undefined) {
      closing = closeServer(server);
    }
    return closing;
  };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) {
        reject(error);
        return;
      }
      resolve();
    });
    // A connection the other side keeps busy would hold the close until it gives up.
    server.closeAllConnections();
  });
}
