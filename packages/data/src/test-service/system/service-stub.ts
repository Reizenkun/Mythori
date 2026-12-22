import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ServiceStub,
  ServiceStubSetup,
  StubChatAnswer,
  StubFinish,
  StubRequest,
} from '../types/service-stub.ts';

const LOOPBACK_HOST = '127.0.0.1';
const MODEL_LIST_PATH = '/v1/models';
const KEY_PATH = '/v1/key';
const CHAT_PATH = '/v1/chat/completions';

/** The tokens the stub counts for every text answer it streams. */
export const STUB_TOKENS = { input: 5, output: 7 } as const;

/** What every event of a streamed answer holds. */
const CHUNK_HEAD = { id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'stub' };

interface StubAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** What a chat request needs of its stub once its body came. */
interface ChatStub {
  setup: ServiceStubSetup;
  chat: (request: StubRequest) => StubChatAnswer;
  requests: StubRequest[];
}

/**
 * A model service on a free port of 127.0.0.1 that lists the setup's models and, with a script,
 * answers chat requests as the script says, for tests.
 */
export function startServiceStub(setup: ServiceStubSetup): Promise<ServiceStub> {
  const requests: StubRequest[] = [];
  const server = createServer((request, response) => {
    // Taken at the headers: a script set or removed while the body comes does not touch this
    // request.
    const chat = setup.chat;
    if (chat !== undefined && isChatRequest(request)) {
      void answerChat(request, response, { setup, chat, requests });
      return;
    }
    const stubRequest = stubRequestOf(request);
    requests.push(stubRequest);
    writeJson(response, answerTo(stubRequest, setup));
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

function pathnameOf(path: string): string {
  return new URL(path, `http://${LOOPBACK_HOST}`).pathname;
}

function isChatRequest(request: IncomingMessage): boolean {
  return request.method === 'POST' && pathnameOf(request.url ?? '') === CHAT_PATH;
}

function answerTo(request: StubRequest, setup: ServiceStubSetup): StubAnswer {
  const pathname = pathnameOf(request.path);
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

function writeJson(response: ServerResponse, answer: StubAnswer): void {
  response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
  response.end(JSON.stringify(answer.body));
}

/**
 * Reads a chat request to its end, records it and plays its answer. A request cut off first gets
 * neither.
 */
async function answerChat(
  request: IncomingMessage,
  response: ServerResponse,
  stub: ChatStub,
): Promise<void> {
  const text = await bodyOf(request);
  if (text === undefined) {
    return;
  }
  const body = jsonObjectOf(text);
  const record = body === undefined ? stubRequestOf(request) : { ...stubRequestOf(request), body };
  stub.requests.push(record);
  play(response, chatAnswerTo(record, stub));
}

/** The body as text once it came whole; undefined when the request was cut off first. */
function bodyOf(request: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => {
      parts.push(part);
    });
    request.once('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    // A request cut off closes without an end, and emits no error while nothing listens for one.
    request.once('close', () => resolve(undefined));
  });
}

/** The text read as a JSON object; undefined when it is not JSON or holds no object. */
function jsonObjectOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stub's own refusal of a chat request, or else the script's answer. */
function chatAnswerTo(record: StubRequest, stub: ChatStub): StubChatAnswer {
  if (record.body === undefined) {
    return { kind: 'error', status: 400, message: 'the request body is not a JSON object' };
  }
  if (isKeyRejected(record, stub.setup)) {
    return { kind: 'error', status: 401, message: 'invalid api key' };
  }
  if (record.body.stream !== true) {
    return { kind: 'error', status: 400, message: 'the stub answers a stream only' };
  }
  return stub.chat(record);
}

function play(response: ServerResponse, answer: StubChatAnswer): void {
  switch (answer.kind) {
    case 'text':
      writeStream(response, answer.content, answer.finish ?? 'stop');
      return;
    case 'error':
      writeJson(response, {
        status: answer.status,
        body: { error: { message: answer.message } },
        headers: answer.headers,
      });
      return;
    case 'silent':
      // Nothing is written: the request is held until the client gives up or the stub closes.
      return;
    case 'broken':
      breakConnection(response, answer);
      return;
  }
}

/** Writes what comes of the answer before the break, if anything, and destroys the connection. */
function breakConnection(
  response: ServerResponse,
  answer: Extract<StubChatAnswer, { kind: 'broken' }>,
): void {
  if (answer.at === 'start') {
    response.destroy();
    return;
  }
  const isStream = answer.at === 'stream';
  const contentType = isStream ? 'text/event-stream' : 'application/json';
  const part = isStream ? contentEvent(answer.content) : answer.body;
  response.writeHead(200, { 'content-type': contentType });
  // Destroyed before the write is over, the connection may take the part with it.
  response.write(part, () => response.destroy());
}

/** A stream as an OpenAI-compatible service sends it: the content in one piece, then the finish. */
function writeStream(response: ServerResponse, content: string, finish: StubFinish): void {
  const usage = {
    prompt_tokens: STUB_TOKENS.input,
    completion_tokens: STUB_TOKENS.output,
    total_tokens: STUB_TOKENS.input + STUB_TOKENS.output,
  };
  const choices = [{ index: 0, delta: {}, finish_reason: finish }];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(contentEvent(content));
  response.write(eventOf({ ...CHUNK_HEAD, choices, usage }));
  response.end('data: [DONE]\n\n');
}

/** The first event of a stream: the whole content, and no finish yet. */
function contentEvent(content: string): string {
  const choices = [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }];
  return eventOf({ ...CHUNK_HEAD, choices });
}

/** A chunk as an event of a stream. */
function eventOf(chunk: object): string {
  // JSON writes a line break of the content as an escape, so an event stays on its one line.
  return `data: ${JSON.stringify(chunk)}\n\n`;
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
