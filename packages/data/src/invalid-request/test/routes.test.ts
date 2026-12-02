import { type AnyElysia, Elysia, t } from 'elysia';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { invalidRequestAnswer } from '../routes.ts';

// Shaped like a service's key, so an answer that sends it back shows.
const SERVICE_KEY = 'sk-test-0123456789abcdefghijkl';

// The field under which Elysia's own answer sends the rejected part back.
const ECHO_FIELD = 'found';

const serviceBody = z.object({
  key: z.string(),
  name: z.string(),
  kind: z.enum(['openai', 'anthropic']).optional(),
});

const nestedBody = z.object({ a: z.object({ b: z.array(z.object({ c: z.string() })) }) });

const ADDRESS_MESSAGE = 'The address starts with https://';

const refinedBody = z
  .object({ key: z.string(), address: z.string() })
  .refine((input) => input.address.startsWith('https://'), {
    path: ['address'],
    error: ADDRESS_MESSAGE,
  });

// Elysia's own validator: it gives an issue's path as a JSON Pointer, not in the dotted form.
const typeboxBody = t.Object({ key: t.String(), name: t.String() });
const typeboxNestedBody = t.Object({
  key: t.String(),
  a: t.Object({ b: t.Array(t.Object({ c: t.String() })) }),
});
const typeboxEscapedBody = t.Object({ key: t.String(), 'x/y~z': t.String() });
const typeboxListBody = t.Array(t.String());

interface Answer {
  status: number;
  contentType: string | null;
  text: string;
}

function servedApp() {
  const plugin = new Elysia().post('/plugin/services', ({ body }) => body, { body: serviceBody });
  return new Elysia()
    .use(invalidRequestAnswer())
    .post('/services', ({ body }) => body, { body: serviceBody })
    .get('/services', ({ query }) => query, {
      query: z.object({ kind: z.enum(['openai', 'anthropic']) }),
    })
    .get('/services/:id', ({ params }) => params, { params: z.object({ id: z.uuid() }) })
    .post('/nested', ({ body }) => body, { body: nestedBody })
    .post('/refined', ({ body }) => body, { body: refinedBody })
    .post('/typebox', ({ body }) => body, { body: typeboxBody })
    .post('/typebox/nested', ({ body }) => body, { body: typeboxNestedBody })
    .post('/typebox/escaped', ({ body }) => body, { body: typeboxEscapedBody })
    .post('/typebox/list', ({ body }) => body, { body: typeboxListBody })
    .use(plugin);
}

async function send(app: AnyElysia, path: string, init: RequestInit = {}): Promise<Answer> {
  const answer = await app.handle(new Request(`http://localhost${path}`, init));
  const text = await answer.text();
  return { status: answer.status, contentType: answer.headers.get('content-type'), text };
}

function postJson(app: AnyElysia, path: string, body: unknown): Promise<Answer> {
  return send(app, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function expectNoEcho(answer: Answer): void {
  expect(answer.text).not.toContain(SERVICE_KEY);
  expect(answer.text).not.toContain(ECHO_FIELD);
}

function issuesOf(answer: Answer): { on: string; paths: string[] } {
  const { error } = JSON.parse(answer.text) as {
    error: { on: string; issues: Array<{ path: string }> };
  };
  return { on: error.on, paths: error.issues.map((issue) => issue.path) };
}

describe('the answer to a request that fails its schema', () => {
  test.each([
    {
      name: 'another field wrong while the key is right',
      path: '/services',
      body: { key: SERVICE_KEY, name: 5 },
      issuePath: 'name',
    },
    {
      name: 'the key where an enum goes',
      path: '/services',
      body: { key: 'k', name: 'n', kind: SERVICE_KEY },
      issuePath: 'kind',
    },
    {
      name: 'the key inside an array where a string goes',
      path: '/services',
      body: { key: [SERVICE_KEY], name: 'n' },
      issuePath: 'key',
    },
    {
      name: 'the key as the whole body',
      path: '/services',
      body: SERVICE_KEY,
      issuePath: 'root',
    },
    {
      name: 'a nested field',
      path: '/nested',
      body: { a: { b: [{ c: SERVICE_KEY }, { c: 5 }] } },
      issuePath: 'a.b.1.c',
    },
  ])('answers $name with 422 and the issue path, without the key', async (row) => {
    const answer = await postJson(servedApp(), row.path, row.body);
    expect(answer.status).toBe(422);
    expect(issuesOf(answer)).toEqual({ on: 'body', paths: [row.issuePath] });
    expectNoEcho(answer);
  });

  test.each([
    {
      name: 'a wrong field',
      path: '/typebox',
      body: { key: SERVICE_KEY, name: 5 },
      issuePath: 'name',
    },
    {
      name: 'a wrong item in a nested list',
      path: '/typebox/nested',
      body: { key: SERVICE_KEY, a: { b: [{ c: SERVICE_KEY }, { c: 5 }] } },
      issuePath: 'a.b.1.c',
    },
    {
      name: 'a field whose name holds a slash and a tilde',
      path: '/typebox/escaped',
      body: { key: SERVICE_KEY, 'x/y~z': 5 },
      issuePath: 'x/y~z',
    },
    {
      name: 'a body of the wrong type',
      path: '/typebox/list',
      body: { key: SERVICE_KEY },
      issuePath: 'root',
    },
  ])('answers $name on a TypeBox route with the dotted issue path', async (row) => {
    const answer = await postJson(servedApp(), row.path, row.body);
    expect(answer.status).toBe(422);
    expect(issuesOf(answer)).toEqual({ on: 'body', paths: [row.issuePath] });
    expectNoEcho(answer);
  });

  test('sends the exact body as JSON', async () => {
    const answer = await postJson(servedApp(), '/services', { key: SERVICE_KEY, name: 5 });
    expect(answer.status).toBe(422);
    expect(answer.contentType).toBe('application/json');
    expect(JSON.parse(answer.text)).toEqual({
      error: {
        code: 'request.invalid',
        on: 'body',
        issues: [{ path: 'name', message: 'Invalid input: expected string, received number' }],
      },
    });
  });

  test('gives the path and the message a refine names', async () => {
    const answer = await postJson(servedApp(), '/refined', {
      key: SERVICE_KEY,
      address: 'ftp://example.com',
    });
    expect(answer.status).toBe(422);
    expect(JSON.parse(answer.text).error.issues).toEqual([
      { path: 'address', message: ADDRESS_MESSAGE },
    ]);
    expectNoEcho(answer);
  });

  test('answers the key in a path parameter with 422 on params', async () => {
    const answer = await send(servedApp(), `/services/${SERVICE_KEY}`);
    expect(answer.status).toBe(422);
    expect(issuesOf(answer)).toEqual({ on: 'params', paths: ['id'] });
    expectNoEcho(answer);
  });

  test('answers the key in the query with 422 on query', async () => {
    const answer = await send(servedApp(), `/services?kind=${SERVICE_KEY}`);
    expect(answer.status).toBe(422);
    expect(issuesOf(answer)).toEqual({ on: 'query', paths: ['kind'] });
    expectNoEcho(answer);
  });

  test('passes the key as an unknown field name and leaves it out of what the route gets', async () => {
    const answer = await postJson(servedApp(), '/services', {
      key: 'k',
      name: 'n',
      [SERVICE_KEY]: true,
    });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ key: 'k', name: 'n' });
    expectNoEcho(answer);
  });

  test('leaves a body that is not JSON to Elysia, which answers 400 without it', async () => {
    const answer = await send(servedApp(), '/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `{"key":"${SERVICE_KEY}",`,
    });
    expect(answer.status).toBe(400);
    expectNoEcho(answer);
  });

  test('covers a route of a plugin the app uses after the hook', async () => {
    const answer = await postJson(servedApp(), '/plugin/services', { key: SERVICE_KEY, name: 5 });
    expect(answer.status).toBe(422);
    expect(issuesOf(answer)).toEqual({ on: 'body', paths: ['name'] });
    expectNoEcho(answer);
  });

  // Elysia hands the hook an error's own code, so a foreign error can call itself VALIDATION; it
  // holds no issues, and a hook that read them would throw and leave the request unanswered.
  test('leaves to Elysia a foreign error that calls itself VALIDATION', async () => {
    const app = new Elysia().use(invalidRequestAnswer()).get('/foreign', () => {
      throw Object.assign(new Error('marker'), { code: 'VALIDATION', status: 422 });
    });
    const answer = await send(app, '/foreign');
    expect(answer.text).not.toContain('request.invalid');
  });

  // Why the app uses the hook before any route: a route added earlier gets Elysia's own answer,
  // which sends the body back with the key in it.
  test('does not cover a route added before it', async () => {
    const app = new Elysia()
      .post('/services', ({ body }) => body, { body: serviceBody })
      .use(invalidRequestAnswer());
    const answer = await postJson(app, '/services', { key: SERVICE_KEY, name: 5 });
    expect(answer.status).toBe(422);
    expect(answer.text).toContain(ECHO_FIELD);
    expect(answer.text).toContain(SERVICE_KEY);
  });
});
