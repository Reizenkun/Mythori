import { afterEach, describe, expect, test, vi } from 'vitest';
import { keyGuardedFetch } from '../../clients/key-guard.ts';

// A made-up key, shaped like a service's.
const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
const ADDRESS = 'https://service.example/v1/models';

interface SeenRequest {
  input: unknown;
  init: RequestInit | undefined;
}

function answering(answer: Response, seen: SeenRequest[] = []): typeof fetch {
  return async (input, init) => {
    seen.push({ input, init });
    return answer;
  };
}

/** The fetch a service with a key gets; without one the test fails. */
function guarded(fetchImpl: typeof fetch | undefined): typeof fetch {
  const guardedFetch = keyGuardedFetch(fetchImpl, KEY);
  if (guardedFetch === undefined) throw new Error('a service with a key got no fetch');
  return guardedFetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a service without a key', () => {
  test.each([null, undefined, ''])('%j gets the fetch it was given', (apiKey) => {
    const fetchImpl = answering(new Response());
    expect(keyGuardedFetch(fetchImpl, apiKey)).toBe(fetchImpl);
    expect(keyGuardedFetch(undefined, apiKey)).toBeUndefined();
  });
});

describe('a service with a key', () => {
  test('asks to follow no redirect, and sends the rest as the caller gave it', async () => {
    const seen: SeenRequest[] = [];
    const init = {
      method: 'POST',
      headers: { 'x-api-key': KEY },
      body: '{}',
      signal: new AbortController().signal,
      redirect: 'follow',
    } as const;
    await guarded(answering(new Response(), seen))(ADDRESS, init);
    expect(seen).toEqual([{ input: ADDRESS, init: { ...init, redirect: 'manual' } }]);
    expect(seen[0]?.init?.signal).toBe(init.signal);
  });

  test('asks to follow no redirect when the caller gave no options', async () => {
    const seen: SeenRequest[] = [];
    await guarded(answering(new Response(), seen))(ADDRESS);
    expect(seen).toEqual([{ input: ADDRESS, init: { redirect: 'manual' } }]);
  });

  test.each([
    ['a text', ADDRESS],
    ['a URL', new URL(ADDRESS)],
    ['a Request', new Request(ADDRESS)],
  ])('passes the address on as it is: %s', async (_, input) => {
    const seen: SeenRequest[] = [];
    await guarded(answering(new Response(), seen))(input);
    expect(seen[0]?.input).toBe(input);
  });

  test.each([200, 302, 500])('gives the answer %i back as it came', async (status) => {
    const answer = new Response(null, { status });
    expect(await guarded(answering(answer))(ADDRESS)).toBe(answer);
  });

  test('gives the error of fetch back as it was thrown', async () => {
    const error = new TypeError('fetch failed');
    const failing: typeof fetch = () => Promise.reject(error);
    await expect(guarded(failing)(ADDRESS)).rejects.toBe(error);
  });

  test('given no fetch, takes the global one of the moment of the request', async () => {
    const guardedFetch = guarded(undefined);
    const seen: SeenRequest[] = [];
    const answer = new Response();
    vi.stubGlobal('fetch', answering(answer, seen));
    expect(await guardedFetch(ADDRESS)).toBe(answer);
    expect(seen).toEqual([{ input: ADDRESS, init: { redirect: 'manual' } }]);
  });
});
