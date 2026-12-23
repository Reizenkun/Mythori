import { EventEmitter, once } from 'node:events';
import { type ClientRequest, request as httpRequest, type IncomingMessage } from 'node:http';
import { text as textOf } from 'node:stream/consumers';
import { afterEach, describe, expect, test } from 'vitest';
import { listModels } from '../../../model-layer/index.ts';
import { STUB_TOKENS, startServiceStub } from '../../system/service-stub.ts';
import type {
  ServiceStub,
  ServiceStubSetup,
  StubChatAnswer,
  StubModel,
  StubRequest,
} from '../../types/service-stub.ts';

// Shaped like a service's key.
const SERVICE_KEY = 'sk-test-0123456789abcdefghijkl';

const MODELS: StubModel[] = [{ id: 'model-b', owned_by: 'stub' }, { id: 'model-a' }];

// What a close may take at most while a client keeps a connection busy.
const CLOSE_LIMIT_MS = 2000;

// The length a held request announces and never sends in full.
const HELD_BODY_LENGTH = 10;

const CHAT_PATH = '/v1/chat/completions';

// A chat request as an OpenAI-compatible client sends it.
const CHAT_BODY = {
  model: 'model-a',
  messages: [{ role: 'user', content: 'Say hello.' }],
  stream: true,
};
const CHAT_TEXT = JSON.stringify(CHAT_BODY);

const RIGHT_KEY = `Bearer ${SERVICE_KEY}`;

const TEXT_ANSWER: StubChatAnswer = { kind: 'text', content: 'hello' };

// What a wait for a request to reach the stub may take at most.
const ARRIVAL_LIMIT_MS = 2000;

// How long a client waits for a silent answer, once the stub has its request, before it gives up.
const SILENT_WAIT_MS = 300;

const DATA_FIELD = 'data: ';
const STREAM_END = '[DONE]';

const CHUNK_HEAD = { id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'stub' };

const started: ServiceStub[] = [];

async function startStub(setup: ServiceStubSetup): Promise<ServiceStub> {
  const stub = await startServiceStub(setup);
  started.push(stub);
  return stub;
}

async function get(
  url: string,
  authorization?: string,
): Promise<{ status: number; contentType: string | null; body: unknown }> {
  const headers = new Headers();
  if (authorization !== undefined) {
    headers.set('authorization', authorization);
  }
  const answer = await fetch(url, { headers });
  const body: unknown = await answer.json();
  return { status: answer.status, contentType: answer.headers.get('content-type'), body };
}

/**
 * A request whose body never comes in full: the stub answers it at once, and the connection
 * stays busy waiting for the rest, so no close of idle connections ends it.
 */
async function holdConnection(stub: ServiceStub): Promise<ClientRequest> {
  const request = httpRequest(`${stub.baseUrl}/models`, {
    method: 'POST',
    headers: { 'content-length': String(HELD_BODY_LENGTH) },
  });
  // The stub's close cuts the request off: that is what the test makes it do.
  request.on('error', () => {});
  request.write('x');
  const [response] = (await once(request, 'response')) as [IncomingMessage];
  response.resume();
  return request;
}

/** Posts a chat request with the body as given, and reads the answer as text. */
async function postChat(
  url: string,
  body: string,
  authorization?: string,
): Promise<{ status: number; headers: Headers; text: string }> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (authorization !== undefined) {
    headers.set('authorization', authorization);
  }
  const answer = await fetch(url, { method: 'POST', headers, body });
  return { status: answer.status, headers: answer.headers, text: await answer.text() };
}

/**
 * A chat request that has sent its headers and waits to send its body: it asks the stub to let
 * the body come, and the stub lets it come once it has taken the request.
 */
async function chatRequestTaken(stub: ServiceStub, contentLength: number): Promise<ClientRequest> {
  const request = httpRequest(`${stub.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-length': String(contentLength), expect: '100-continue' },
  });
  request.flushHeaders();
  await once(request, 'continue', { signal: AbortSignal.timeout(ARRIVAL_LIMIT_MS) });
  return request;
}

/** The events of a stream, each as the JSON it carries, the stream's end as it is written. */
function eventsOf(stream: string): unknown[] {
  const events = stream.split('\n\n');
  // A stream ends with the blank line of its last event.
  expect(events.pop()).toBe('');
  return events.map((event) => {
    const data = event.startsWith(DATA_FIELD) ? event.slice(DATA_FIELD.length) : event;
    return data === STREAM_END ? data : JSON.parse(data);
  });
}

function contentChunk(content: string): unknown {
  return {
    ...CHUNK_HEAD,
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
  };
}

function finishChunk(finish: string): unknown {
  return {
    ...CHUNK_HEAD,
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    usage: {
      prompt_tokens: STUB_TOKENS.input,
      completion_tokens: STUB_TOKENS.output,
      total_tokens: STUB_TOKENS.input + STUB_TOKENS.output,
    },
  };
}

/** A script that gives every request the same answer and keeps what it was asked. */
function scriptOf(answer: StubChatAnswer): {
  chat: (request: StubRequest) => StubChatAnswer;
  asked: StubRequest[];
} {
  const asked: StubRequest[] = [];
  return {
    asked,
    chat: (request) => {
      asked.push(request);
      return answer;
    },
  };
}

/** A script that never answers and tells, by a `chat` event, when a request reached it. */
function silentScript(): {
  chat: (request: StubRequest) => StubChatAnswer;
  arrivals: EventEmitter;
} {
  const arrivals = new EventEmitter();
  return {
    arrivals,
    chat: (request) => {
      arrivals.emit('chat', request);
      return { kind: 'silent' };
    },
  };
}

function arrivalOf(script: { arrivals: EventEmitter }): Promise<unknown[]> {
  return once(script.arrivals, 'chat', { signal: AbortSignal.timeout(ARRIVAL_LIMIT_MS) });
}

afterEach(async () => {
  await Promise.all(started.map((stub) => stub.close()));
  started.length = 0;
});

describe('the service stub', () => {
  test.each([
    { name: 'the plain list', query: '' },
    { name: 'the detailed list', query: '?detailed=true' },
  ])('answers $name with the setup models', async ({ query }) => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    const answer = await get(`${stub.baseUrl}/models${query}`, `Bearer ${SERVICE_KEY}`);
    expect(answer.status).toBe(200);
    expect(answer.contentType).toBe('application/json');
    expect(answer.body).toEqual({ object: 'list', data: MODELS });
  });

  test.each([
    { name: 'a wrong key', authorization: 'Bearer sk-test-another-key' },
    { name: 'no key', authorization: undefined },
  ])('answers 401 to $name', async ({ authorization }) => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    const answer = await get(`${stub.baseUrl}/models`, authorization);
    expect(answer.status).toBe(401);
    expect(answer.body).toEqual({ error: { message: 'invalid api key' } });
  });

  test.each([
    { name: 'no key', authorization: undefined },
    { name: 'any key', authorization: 'Bearer sk-test-any-key' },
  ])('without a key of its own lets a request with $name through', async ({ authorization }) => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    const answer = await get(`${stub.baseUrl}/models`, authorization);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ object: 'list', data: MODELS });
  });

  test('answers a key request with the right key', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    const answer = await get(`${stub.baseUrl}/key`, `Bearer ${SERVICE_KEY}`);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ data: { label: 'stub' } });
  });

  test.each([
    { name: 'a wrong key', authorization: 'Bearer sk-test-another-key' },
    { name: 'no key', authorization: undefined },
  ])('answers a key request with $name with 401', async ({ authorization }) => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    const answer = await get(`${stub.baseUrl}/key`, authorization);
    expect(answer.status).toBe(401);
    expect(answer.body).toEqual({ error: { message: 'invalid api key' } });
  });

  test('without a key of its own answers a key request', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    expect((await get(`${stub.baseUrl}/key`)).status).toBe(200);
  });

  test('with a public list answers the list to a wrong key, and still refuses it the key', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS, isListPublic: true });
    const wrongKey = 'Bearer sk-test-another-key';
    const list = await get(`${stub.baseUrl}/models`, wrongKey);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ object: 'list', data: MODELS });
    expect((await get(`${stub.baseUrl}/key`, wrongKey)).status).toBe(401);
  });

  test('without a public list refuses the list a wrong key', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS, isListPublic: false });
    const answer = await get(`${stub.baseUrl}/models`, 'Bearer sk-test-another-key');
    expect(answer.status).toBe(401);
  });

  test('answers an unknown path with 404 in JSON', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    const answer = await get(`${stub.baseUrl}/chat/completions`);
    expect(answer.status).toBe(404);
    expect(answer.contentType).toBe('application/json');
    expect(answer.body).toEqual({ error: { message: 'not found' } });
  });

  test('records each request with its method, its path with the query and its authorization', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    await get(`${stub.baseUrl}/models?detailed=true`, `Bearer ${SERVICE_KEY}`);
    await get(`${stub.baseUrl}/other`);
    expect(stub.requests).toEqual([
      { method: 'GET', path: '/v1/models?detailed=true', authorization: `Bearer ${SERVICE_KEY}` },
      { method: 'GET', path: '/v1/other', authorization: null },
    ]);
  });

  test('is listed by the model layer as an openai-compatible service at its address', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS });
    const models = await listModels({
      kind: 'openai-compatible',
      name: 'stub',
      baseUrl: stub.baseUrl,
      apiKey: SERVICE_KEY,
    });
    expect(models.map((model) => model.id)).toEqual(['model-a', 'model-b']);
  });

  test('refuses a connection once closed', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    await get(`${stub.baseUrl}/models`);
    await stub.close();
    await expect(fetch(`${stub.baseUrl}/models`)).rejects.toThrow();
  });

  test('resolves a second close', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    await stub.close();
    await expect(stub.close()).resolves.toBeUndefined();
  });

  test('closes within 2 s while a client keeps a connection busy', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    const request = await holdConnection(stub);
    const startedAt = performance.now();
    await stub.close();
    const elapsedMs = performance.now() - startedAt;
    request.destroy();
    expect(elapsedMs).toBeLessThan(CLOSE_LIMIT_MS);
  });

  test('gives two stubs two ports', async () => {
    const first = await startStub({ apiKey: null, models: MODELS });
    const second = await startStub({ apiKey: null, models: MODELS });
    expect(first.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(second.baseUrl).not.toBe(first.baseUrl);
  });
});

test('the service stub listens on the port it is given', async () => {
  const first = await startStub({ apiKey: null, models: MODELS });
  const port = Number(new URL(first.baseUrl).port);
  // The first one holds the port, so nothing but a stub that asks for it is refused.
  await expect(startStub({ apiKey: null, models: MODELS, port })).rejects.toMatchObject({
    code: 'EADDRINUSE',
  });
});

describe('the service stub answering chat', () => {
  test('without a script answers a chat request with 404 and records it without its body', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    expect(answer.status).toBe(404);
    expect(JSON.parse(answer.text)).toEqual({ error: { message: 'not found' } });
    expect(stub.requests).toStrictEqual([{ method: 'POST', path: CHAT_PATH, authorization: null }]);
  });

  test('with a script answers a GET on the chat path with 404, without asking the script', async () => {
    const script = scriptOf(TEXT_ANSWER);
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const answer = await get(`${stub.baseUrl}/chat/completions`);
    expect(answer.status).toBe(404);
    expect(script.asked).toEqual([]);
  });

  test('streams a text answer in exactly three events, with the stub token count', async () => {
    const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS, chat: () => TEXT_ANSWER });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT, RIGHT_KEY);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('text/event-stream');
    expect(eventsOf(answer.text)).toEqual([contentChunk('hello'), finishChunk('stop'), STREAM_END]);
  });

  test.each([
    { name: 'no finish', finish: undefined, expected: 'stop' },
    { name: 'a length finish', finish: 'length', expected: 'length' },
    { name: 'a content filter finish', finish: 'content_filter', expected: 'content_filter' },
  ] as const)('ends a text answer with $name as $expected', async ({ finish, expected }) => {
    const stub = await startStub({
      apiKey: null,
      models: MODELS,
      chat: () => ({ kind: 'text', content: 'hello', finish }),
    });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    expect(eventsOf(answer.text)).toEqual([
      contentChunk('hello'),
      finishChunk(expected),
      STREAM_END,
    ]);
  });

  test.each([
    { name: 'a quote and a backslash', content: 'say "yes" \\ no' },
    { name: 'a line break and an empty line', content: 'first\n\nsecond\r\nthird' },
    { name: 'letters outside ASCII', content: 'é ж 字' },
    { name: 'the shape of an event', content: `${DATA_FIELD}${STREAM_END}\n\n` },
    { name: 'nothing', content: '' },
  ])('keeps a text answer with $name whole in its stream', async ({ content }) => {
    const stub = await startStub({
      apiKey: null,
      models: MODELS,
      chat: () => ({ kind: 'text', content }),
    });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    expect(eventsOf(answer.text)).toEqual([contentChunk(content), finishChunk('stop'), STREAM_END]);
  });

  test.each([
    { status: 429, message: 'Too many requests' },
    { status: 500, message: 'Internal error' },
    { status: 503, message: 'Overloaded' },
    { status: 402, message: 'no credits' },
  ])('plays an error $status with its message and its headers', async ({ status, message }) => {
    const stub = await startStub({
      apiKey: null,
      models: MODELS,
      chat: () => ({ kind: 'error', status, message, headers: { 'retry-after-ms': '300' } }),
    });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    expect(answer.status).toBe(status);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(answer.headers.get('retry-after-ms')).toBe('300');
    expect(JSON.parse(answer.text)).toEqual({ error: { message } });
  });

  test('keeps a silent answer until the client gives up, with the request recorded', async () => {
    const script = silentScript();
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const arrival = arrivalOf(script);
    const giveUp = new AbortController();
    const answer = fetch(`${stub.baseUrl}/chat/completions`, {
      method: 'POST',
      body: CHAT_TEXT,
      signal: giveUp.signal,
    });
    // The client's wait starts once the stub has the request: a request slow to send is not cut
    // off before its body is whole.
    const [arrived] = await Promise.allSettled([arrival]);
    setTimeout(() => giveUp.abort(), SILENT_WAIT_MS);
    const [answered] = await Promise.allSettled([answer]);
    expect(arrived.status, 'the request reached the stub').toBe('fulfilled');
    expect(answered).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
    expect(stub.requests).toEqual([
      { method: 'POST', path: CHAT_PATH, authorization: null, body: CHAT_BODY },
    ]);
  });

  test('closes within 2 s while a silent answer holds a request', async () => {
    const script = silentScript();
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const arrival = arrivalOf(script);
    const request = httpRequest(`${stub.baseUrl}/chat/completions`, { method: 'POST' });
    // The stub's close cuts the request off: that is what the test makes it do.
    request.on('error', () => {});
    request.end(CHAT_TEXT);
    await arrival;
    const startedAt = performance.now();
    await stub.close();
    const elapsedMs = performance.now() - startedAt;
    request.destroy();
    expect(elapsedMs).toBeLessThan(CLOSE_LIMIT_MS);
  });

  test.each([
    { name: 'a wrong key', authorization: 'Bearer sk-test-another-key' },
    { name: 'no key', authorization: undefined },
  ])(
    'answers a chat request with $name with 401, records it and does not ask the script',
    async ({ authorization }) => {
      const script = scriptOf(TEXT_ANSWER);
      const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS, chat: script.chat });
      const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT, authorization);
      expect(answer.status).toBe(401);
      expect(answer.headers.get('content-type')).toBe('application/json');
      expect(JSON.parse(answer.text)).toEqual({ error: { message: 'invalid api key' } });
      expect(script.asked).toEqual([]);
      expect(stub.requests).toEqual([
        { method: 'POST', path: CHAT_PATH, authorization: authorization ?? null, body: CHAT_BODY },
      ]);
    },
  );

  test('without a key of its own asks the script for a chat request with no key', async () => {
    const script = scriptOf(TEXT_ANSWER);
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    expect(answer.status).toBe(200);
    expect(script.asked).toEqual([
      { method: 'POST', path: CHAT_PATH, authorization: null, body: CHAT_BODY },
    ]);
  });

  test.each([
    { name: 'cut JSON', body: '{' },
    { name: 'nothing', body: '' },
    { name: 'an array', body: '[]' },
    { name: 'a number', body: '5' },
    { name: 'null', body: 'null' },
  ])(
    'answers a chat request with $name as its body with 400, without asking the script',
    async ({ body }) => {
      const script = scriptOf(TEXT_ANSWER);
      const stub = await startStub({ apiKey: SERVICE_KEY, models: MODELS, chat: script.chat });
      const answer = await postChat(`${stub.baseUrl}/chat/completions`, body, RIGHT_KEY);
      expect(answer.status).toBe(400);
      expect(answer.headers.get('content-type')).toBe('application/json');
      expect(JSON.parse(answer.text)).toEqual({
        error: { message: 'the request body is not a JSON object' },
      });
      expect(script.asked).toEqual([]);
      expect(stub.requests).toStrictEqual([
        { method: 'POST', path: CHAT_PATH, authorization: RIGHT_KEY },
      ]);
    },
  );

  test.each([
    { name: 'a request that turns the stream off', body: { ...CHAT_BODY, stream: false } },
    { name: 'a request that does not ask for a stream', body: { model: 'model-a', messages: [] } },
  ])('answers $name with 400, records its body and does not ask the script', async ({ body }) => {
    const script = scriptOf(TEXT_ANSWER);
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const answer = await postChat(`${stub.baseUrl}/chat/completions`, JSON.stringify(body));
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.text)).toEqual({
      error: { message: 'the stub answers a stream only' },
    });
    expect(script.asked).toEqual([]);
    expect(stub.requests).toEqual([{ method: 'POST', path: CHAT_PATH, authorization: null, body }]);
  });

  test('asks the script once for each chat request, in order, with its record', async () => {
    const asked: StubRequest[] = [];
    const stub = await startStub({
      apiKey: null,
      models: MODELS,
      chat: (request) => {
        asked.push(request);
        return { kind: 'text', content: String(request.body?.model) };
      },
    });
    const url = `${stub.baseUrl}/chat/completions`;
    const first = await postChat(url, JSON.stringify({ ...CHAT_BODY, model: 'model-a' }));
    const second = await postChat(url, JSON.stringify({ ...CHAT_BODY, model: 'model-b' }));
    expect(eventsOf(first.text)[0]).toEqual(contentChunk('model-a'));
    expect(eventsOf(second.text)[0]).toEqual(contentChunk('model-b'));
    expect(stub.requests.map((request) => request.body?.model)).toEqual(['model-a', 'model-b']);
    expect(asked).toEqual(stub.requests);
  });

  test('keeps a chat request until the answer its script promises is there', async () => {
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<StubChatAnswer>();
    const chat = () => {
      asked.resolve();
      return answer.promise;
    };
    const stub = await startStub({ apiKey: null, models: MODELS, chat });
    const posted = postChat(`${stub.baseUrl}/chat/completions`, CHAT_TEXT);
    await asked.promise;
    answer.resolve(TEXT_ANSWER);
    expect(eventsOf((await posted).text)[0]).toEqual(contentChunk('hello'));
  });

  test('takes a chat path with a query for a chat request', async () => {
    const stub = await startStub({ apiKey: null, models: MODELS, chat: () => TEXT_ANSWER });
    const answer = await postChat(`${stub.baseUrl}/chat/completions?x=1`, CHAT_TEXT);
    expect(answer.status).toBe(200);
    expect(stub.requests).toEqual([
      { method: 'POST', path: `${CHAT_PATH}?x=1`, authorization: null, body: CHAT_BODY },
    ]);
  });

  test('leaves no record of a chat request whose body never ends, and closes within 2 s', async () => {
    const script = scriptOf(TEXT_ANSWER);
    const stub = await startStub({ apiKey: null, models: MODELS, chat: script.chat });
    const request = await chatRequestTaken(stub, HELD_BODY_LENGTH);
    // The stub's close cuts the request off: that is what the test makes it do.
    request.on('error', () => {});
    request.write('x');
    const startedAt = performance.now();
    await stub.close();
    const elapsedMs = performance.now() - startedAt;
    request.destroy();
    expect(elapsedMs).toBeLessThan(CLOSE_LIMIT_MS);
    expect(stub.requests).toEqual([]);
    expect(script.asked).toEqual([]);
  });

  test('plays the script that was set when a request came, though another is set before its body ends', async () => {
    const setup: ServiceStubSetup = { apiKey: null, models: MODELS, chat: () => TEXT_ANSWER };
    const stub = await startStub(setup);
    const request = await chatRequestTaken(stub, Buffer.byteLength(CHAT_TEXT));
    setup.chat = () => ({ kind: 'text', content: 'another script' });
    request.end(CHAT_TEXT);
    const [response] = (await once(request, 'response', {
      signal: AbortSignal.timeout(ARRIVAL_LIMIT_MS),
    })) as [IncomingMessage];
    expect(eventsOf(await textOf(response))).toEqual([
      contentChunk('hello'),
      finishChunk('stop'),
      STREAM_END,
    ]);
  });
});
