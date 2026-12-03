import { once } from 'node:events';
import { type ClientRequest, request as httpRequest, type IncomingMessage } from 'node:http';
import { afterEach, describe, expect, test } from 'vitest';
import { listModels } from '../../../model-layer/index.ts';
import { startServiceStub } from '../../tools/service-stub.ts';
import type { ServiceStub, ServiceStubSetup, StubModel } from '../../types/service-stub.ts';

// Shaped like a service's key.
const SERVICE_KEY = 'sk-test-0123456789abcdefghijkl';

const MODELS: StubModel[] = [{ id: 'model-b', owned_by: 'stub' }, { id: 'model-a' }];

// What a close may take at most while a client keeps a connection busy.
const CLOSE_LIMIT_MS = 2000;

// The length a held request announces and never sends in full.
const HELD_BODY_LENGTH = 10;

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
