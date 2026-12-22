import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { windowServiceDoors } from '../../tools/service-doors.ts';
import { backendService, card, FIRST_ID } from '../fakes/service-cards.ts';

const TOKEN = '0123456789abcdef'.repeat(4);
const LIST_URL = 'http://127.0.0.1:4100/api/model-services';

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: TOKEN }));
});

afterEach(() => {
  removeFakeShell();
});

describe('list()', () => {
  test('reads the services at the address the shell gives, with the launch token', async () => {
    const calls = stubFetch(() => Response.json([backendService()]));

    expect(await windowServiceDoors().list()).toEqual({ status: 'ok', value: [card()] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: LIST_URL, method: 'GET', body: null });
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
  });

  test('one broken card makes the answer unreadable', async () => {
    stubFetch(() => Response.json([backendService(), { ...backendService(), status: 'sleeping' }]));

    expect(await windowServiceDoors().list()).toEqual({
      status: 'failed',
      failure: { kind: 'unreadable', httpStatus: 200 },
    });
  });
});

describe('add()', () => {
  test('posts the draft alone to the address the shell gives, with the launch token', async () => {
    const calls = stubFetch(() => Response.json(backendService()));
    const draft = {
      name: 'Main service',
      kind: 'anthropic',
      baseUrl: null,
      apiKey: 'a-key',
    } as const;

    const answer = await windowServiceDoors().add(draft);

    expect(answer).toEqual({ status: 'ok', value: card() });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: LIST_URL, method: 'POST', redirect: 'error' });
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual(draft);
  });

  test('sends nothing to the address of the service itself', async () => {
    const calls = stubFetch(() => Response.json(backendService()));

    await windowServiceDoors().add({
      name: 'Outside',
      kind: 'openai-compatible',
      baseUrl: 'https://outside.example/v1',
      apiKey: 'a-key',
    });

    expect(calls.map(({ url }) => url)).toEqual([LIST_URL]);
  });
});

test('check() posts to the service without a body, with the launch token', async () => {
  const calls = stubFetch(() => Response.json(backendService({ status: 'ok' })));

  const answer = await windowServiceDoors().check(FIRST_ID);

  expect(answer).toEqual({ status: 'ok', value: card({ status: 'ok' }) });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    url: `${LIST_URL}/${FIRST_ID}/check`,
    method: 'POST',
    body: null,
  });
  expect(calls[0]?.headers.has('content-type')).toBe(false);
  expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
});

test.each([
  { name: 'the answer of the backend', answer: () => Response.json({ ok: true }) },
  { name: 'an empty answer', answer: () => new Response(null, { status: 204 }) },
])(
  'remove() deletes the service without a body, with the launch token: $name',
  async ({ answer }) => {
    const calls = stubFetch(answer);

    expect(await windowServiceDoors().remove(FIRST_ID)).toMatchObject({ status: 'ok' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${LIST_URL}/${FIRST_ID}`,
      method: 'DELETE',
      body: null,
      redirect: 'error',
    });
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
  },
);

test.each(['https://models.example/v1', null])(
  'replaceKey() sends the key and the address %s to the backend alone, with the launch token',
  async (baseUrl) => {
    const kind = baseUrl === null ? 'anthropic' : 'openai-compatible';
    const calls = stubFetch(() => Response.json(backendService({ kind, baseUrl })));

    const answer = await windowServiceDoors().replaceKey(FIRST_ID, { apiKey: 'a-key', baseUrl });

    expect(answer).toEqual({ status: 'ok', value: card({ kind, baseUrl }) });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${LIST_URL}/${FIRST_ID}`,
      method: 'PATCH',
      redirect: 'error',
    });
    expect(calls[0]?.headers.get(LAUNCH_TOKEN_HEADER)).toBe(TOKEN);
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '')).toStrictEqual({ apiKey: 'a-key', baseUrl });
  },
);
