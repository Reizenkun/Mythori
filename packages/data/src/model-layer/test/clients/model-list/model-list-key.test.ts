import { describe, expect, test } from 'vitest';
import { confirmKey, ModelListError } from '../../../clients/model-list.ts';
import type { ProviderConfig, ProviderKind } from '../../../types/provider-factory.ts';

const SERVICE_KEY = 'sk-or-v1-test-key';
const OPENROUTER: ProviderConfig = { kind: 'openrouter', name: 'o', apiKey: SERVICE_KEY };

// OpenRouter's own answers to its key request, measured 2026-12-02: no key, a well-formed wrong
// key, and a key in no known form.
const REFUSALS = [
  '{"error":{"message":"No cookie auth credentials found","code":401}}',
  '{"error":{"message":"User not found.","code":401}}',
  '{"error":{"message":"Missing Authentication header","code":401}}',
];

interface SeenRequest {
  url: string;
  headers: Record<string, string>;
}

function answering(status: number, body: string, seen: SeenRequest[] = []): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(body, { status });
  };
}

async function refusal(run: Promise<void>): Promise<ModelListError> {
  const error = await run.catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ModelListError);
  return error as ModelListError;
}

describe('confirmKey', () => {
  test("asks OpenRouter about the key once, with the key and the service's own headers", async () => {
    const seen: SeenRequest[] = [];
    const provider = { ...OPENROUTER, headers: { 'x-title': 'Mythori' } };
    await expect(
      confirmKey(provider, answering(200, '{"data":{}}', seen)),
    ).resolves.toBeUndefined();
    expect(seen).toEqual([
      {
        url: 'https://openrouter.ai/api/v1/key',
        headers: { 'x-title': 'Mythori', authorization: `Bearer ${SERVICE_KEY}` },
      },
    ]);
  });

  test('asks at the service own address, without its trailing slashes', async () => {
    const seen: SeenRequest[] = [];
    const provider = { ...OPENROUTER, baseUrl: 'https://relay.example/api/v1//' };
    await confirmKey(provider, answering(200, '{"data":{}}', seen));
    expect(seen.map((request) => request.url)).toEqual(['https://relay.example/api/v1/key']);
  });

  test('sends no key header without a key, and the refusal is provider.auth', async () => {
    const seen: SeenRequest[] = [];
    const provider = { ...OPENROUTER, apiKey: null };
    const error = await refusal(confirmKey(provider, answering(401, REFUSALS[0] ?? '', seen)));
    expect(error.code).toBe('provider.auth');
    expect(seen[0]?.headers).not.toHaveProperty('authorization');
  });

  test.each([
    ...REFUSALS.map((body) => [401, body] as const),
    [403, '{"error":{"message":"Forbidden","code":403}}'] as const,
  ])('an answer %i is provider.auth: %s', async (status, body) => {
    const error = await refusal(confirmKey(OPENROUTER, answering(status, body)));
    expect(error.code).toBe('provider.auth');
  });

  test.each([
    [500, '{"error":{"message":"Internal Server Error","code":500}}'],
    [404, '{"error":{"message":"Not Found","code":404}}'],
    [200, 'not json'],
  ])('an answer %i of %s is provider.bad_response', async (status, body) => {
    const error = await refusal(confirmKey(OPENROUTER, answering(status, body)));
    expect(error.code).toBe('provider.bad_response');
  });

  test('a request that fails is provider.unreachable', async () => {
    const failing: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const error = await refusal(confirmKey(OPENROUTER, failing));
    expect(error.code).toBe('provider.unreachable');
  });

  test('never puts the key into the address', async () => {
    const seen: SeenRequest[] = [];
    await confirmKey(OPENROUTER, answering(200, '{"data":{}}', seen));
    expect(seen[0]?.url).not.toContain(SERVICE_KEY);
  });

  test.each<ProviderKind>(['anthropic', 'openai', 'google', 'openai-compatible'])(
    'sends a %s service no request',
    async (kind) => {
      const seen: SeenRequest[] = [];
      const provider = { ...OPENROUTER, kind, baseUrl: 'https://relay.example/v1' };
      await expect(confirmKey(provider, answering(200, '{}', seen))).resolves.toBeUndefined();
      expect(seen).toEqual([]);
    },
  );
});
