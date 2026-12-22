import { randomUUIDv7 } from 'node:crypto';
import { MODEL_ID_MAX_CHARACTERS } from '@mythori/shared/schemas/model-choices.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { encryptServiceKey, randomMasterKey } from '../../../keys/index.ts';
import type { ModelInfo, ProviderConfig } from '../../../model-layer/index.ts';
import { ModelListError } from '../../../model-layer/index.ts';
import {
  CHECK_TIMEOUT_MS,
  checkService,
  MODEL_NESTING_MAX_DEPTH,
} from '../../tools/check-service.ts';
import type { ServiceRow } from '../../types/model-services.ts';

const listing = vi.hoisted(() => ({
  replacement: null as
    | ((provider: ProviderConfig, fetchImpl: typeof fetch) => Promise<ModelInfo[]>)
    | null,
}));

vi.mock('../../../model-layer/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../model-layer/index.ts')>();
  return {
    ...actual,
    listModels: (provider: ProviderConfig, fetchImpl: typeof fetch): Promise<ModelInfo[]> => {
      const replacement = listing.replacement;
      if (replacement !== null) {
        return replacement(provider, fetchImpl);
      }
      return actual.listModels(provider, fetchImpl);
    },
  };
});

const SERVICE_KEY = 'sk-test-key-1234';
const ADDRESS = 'http://localhost:1234/v1';
const masterKey = randomMasterKey();
// Far past the depth at which a recursive walk overflowed the stack (about 4,600).
const DEEP_NESTING_LEVELS = 10_000;

// Google answers a wrong or expired key with 400, as it answers a bad argument: these are its
// own bodies.
const GOOGLE_EXPIRED_KEY = {
  code: 400,
  message: 'API key expired. Please renew the API key.',
  status: 'INVALID_ARGUMENT',
  details: [
    {
      '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
      reason: 'API_KEY_INVALID',
      domain: 'googleapis.com',
    },
  ],
};
const GOOGLE_INVALID_KEY = {
  code: 400,
  message: 'API key not valid. Please pass a valid API key.',
  status: 'INVALID_ARGUMENT',
};
const GOOGLE_BAD_ARGUMENT = {
  code: 400,
  message: 'Request contains an invalid argument.',
  status: 'INVALID_ARGUMENT',
};

interface SeenRequest {
  url: URL;
  init: RequestInit | undefined;
}

type Route = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

function aService(fields: Partial<ServiceRow> = {}): ServiceRow {
  const key = encryptServiceKey(masterKey, SERVICE_KEY);
  return {
    id: randomUUIDv7(),
    workspaceId: randomUUIDv7(),
    name: 'local',
    kind: 'openai-compatible',
    baseUrl: ADDRESS,
    keyCipher: key.cipher,
    keyHint: key.hint,
    headers: {},
    structuredMode: null,
    enabled: true,
    status: 'unchecked',
    statusDetail: null,
    checkedAt: null,
    createdAt: new Date(),
    ...fields,
  };
}

/** A fetch that answers by the route; like fetch, it refuses a request whose signal has ended. */
function fakeFetch(route: Route, seen: SeenRequest[] = []): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    seen.push({ url, init });
    init?.signal?.throwIfAborted();
    return route(url, init);
  };
}

/** How the list reads a request that failed. */
function asUnreachable(error: unknown): never {
  throw new ModelListError('provider.unreachable', String(error));
}

/** A service that lists the models at its models address and has nothing else. */
function listing200(models: unknown[]): Route {
  return (url) => {
    if (url.pathname.endsWith('/models')) {
      return Response.json({ data: models });
    }
    return new Response('not found', { status: 404 });
  };
}

function answering(status: number, body: string): Route {
  return () => new Response(body, { status });
}

/** A request that waits until its signal ends it, as fetch does. */
function silent(_url: URL, init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
}

/** A good answer whose body stops halfway and breaks off when the request's signal ends it. */
function cutShort(_url: URL, init: RequestInit | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":[{"id":"model-a"}'));
      const signal = init?.signal;
      signal?.addEventListener('abort', () => controller.error(signal.reason));
    },
  });
  return new Response(body, { status: 200 });
}

/** A body that gives one piece, then does as told when more is read: waits, or breaks off. */
function onePieceThen(
  readOn: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
  onCancel: () => void,
): ReadableStream<Uint8Array> {
  let isPieceGiven = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (isPieceGiven) {
        readOn(controller);
        return;
      }
      isPieceGiven = true;
      controller.enqueue(new TextEncoder().encode('<a href="/login">Found'));
    },
    cancel: onCancel,
  });
}

const waits = () => {};
const breaksOff = (controller: ReadableStreamDefaultController<Uint8Array>) =>
  controller.error(new TypeError('terminated'));

function check(route: Route, service: ServiceRow = aService()) {
  return checkService(service, masterKey, fakeFetch(route));
}

afterEach(() => {
  listing.replacement = null;
  vi.useRealTimers();
});

describe('checkService', () => {
  test('a list it got is ok, fetched with the decrypted key at the stored address', async () => {
    const seen: SeenRequest[] = [];
    const route = listing200([{ id: 'model-b' }, { id: 'model-a', name: 'A' }]);
    const outcome = await checkService(aService(), masterKey, fakeFetch(route, seen));
    if (outcome.status !== 'ok') {
      throw new Error(`the check failed: ${outcome.failure}`);
    }
    expect(outcome.models.map((model) => [model.id, model.name])).toEqual([
      ['model-a', 'A'],
      ['model-b', null],
    ]);
    const headers = seen[0]?.init?.headers as Record<string, string> | undefined;
    expect(seen[0]?.url.href.startsWith(ADDRESS)).toBe(true);
    expect(headers?.authorization).toBe(`Bearer ${SERVICE_KEY}`);
  });

  test.each([
    ['another master key', encryptServiceKey(randomMasterKey(), SERVICE_KEY).cipher],
    ['an unknown form', 'v0:not-a-key'],
  ])('a key encrypted with %s is unreadable, and no request is sent', async (_, keyCipher) => {
    const seen: SeenRequest[] = [];
    const service = aService({ keyCipher });
    const outcome = await checkService(service, masterKey, fakeFetch(listing200([]), seen));
    expect(outcome).toEqual({ status: 'error', failure: 'key_unreadable' });
    expect(seen).toEqual([]);
  });

  test('a stored key a request header cannot carry is unreadable, and no request is sent', async () => {
    const seen: SeenRequest[] = [];
    const service = aService({
      keyCipher: encryptServiceKey(masterKey, `sk-canary\n${SERVICE_KEY}`).cipher,
    });
    const outcome = await checkService(service, masterKey, fakeFetch(listing200([]), seen));
    expect(outcome).toEqual({ status: 'error', failure: 'key_unreadable' });
    expect(seen).toEqual([]);
  });

  test('an id over the limit is a bad answer; one at the limit is ok', async () => {
    const longest = 'm'.repeat(MODEL_ID_MAX_CHARACTERS);
    const tooLong = `${longest}m`;
    expect(await check(listing200([{ id: tooLong }]))).toEqual({
      status: 'error',
      failure: 'bad_response',
    });
    expect(await check(listing200([{ id: longest }]))).toMatchObject({ status: 'ok' });
  });

  test.each([
    ['its id', { id: 'model\u0000a' }],
    ['its name', { id: 'model-a', name: 'Model\u0000A' }],
  ])('a null character in %s is a bad answer', async (_, model) => {
    expect(await check(listing200([model]))).toEqual({ status: 'error', failure: 'bad_response' });
  });

  // The first half of an emoji, as a text cut in the middle of one leaves it.
  test.each([
    ['its id', { id: 'model-\ud83d' }],
    ['its name', { id: 'model-a', name: 'Model \ud83d' }],
  ])('a lone surrogate in %s is a bad answer', async (_, model) => {
    expect(await check(listing200([model]))).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('a whole emoji is ok', async () => {
    const outcome = await check(listing200([{ id: 'model-a', name: 'Model \u{1f600}' }]));
    expect(outcome).toMatchObject({ status: 'ok', models: [{ name: 'Model \u{1f600}' }] });
  });

  // The list keeps a field it does not read as it came, an object too: its property names are
  // stored in jsonb as its values are.
  test.each([
    ['a null character', { '\u0000': 'x' }],
    ['a lone surrogate, deeper down', { label: { '\ud83d': 'x' } }],
  ])('a property name with %s is a bad answer', async (_, name) => {
    const outcome = await check(listing200([{ id: 'model-a', name }]));
    expect(outcome).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('ordinary property names, an emoji among them, are ok', async () => {
    const name = { label: { '\u{1f600}': 'smile', plain: 'text' } };
    const outcome = await check(listing200([{ id: 'model-a', name }]));
    expect(outcome).toMatchObject({ status: 'ok', models: [{ name }] });
  });

  // Written as text: JSON.stringify itself overflows the stack on the deepest of these.
  const nestedArrays = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
  const nestedObjects = (levels: number) => `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`;

  function listWithName(nameJson: string): Route {
    return (url) => {
      if (url.pathname.endsWith('/models')) {
        return new Response(`{"data":[{"id":"model-a","name":${nameJson}}]}`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
  }

  test.each([
    ['arrays', nestedArrays(DEEP_NESTING_LEVELS)],
    ['objects', nestedObjects(DEEP_NESTING_LEVELS)],
  ])('a name of %s nested 10,000 deep is a bad answer', async (_, nameJson) => {
    const outcome = await check(listWithName(nameJson));
    expect(outcome).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test.each([
    ['arrays', nestedArrays],
    ['objects', nestedObjects],
  ])(
    'a name of %s nested to the bound is ok, and one level more is a bad answer',
    async (_, nested) => {
      const atBound = await check(listWithName(nested(MODEL_NESTING_MAX_DEPTH)));
      expect(atBound).toMatchObject({ status: 'ok' });
      const overBound = await check(listWithName(nested(MODEL_NESTING_MAX_DEPTH + 1)));
      expect(overBound).toEqual({ status: 'error', failure: 'bad_response' });
    },
  );

  test("an error that is not the list's own is thrown on, and leaves no timer", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const bug = new Error('a fault of the program');
    listing.replacement = () => Promise.reject(bug);
    await expect(check(listing200([]))).rejects.toBe(bug);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('no answer by the deadline is unreachable, and leaves no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let isSettled = false;
    const pending = check(silent).finally(() => {
      isSettled = true;
    });
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1);
    expect(isSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ status: 'error', failure: 'unreachable' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a body the deadline cut short is unreachable, not a bad answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Google's list is one request: a list of another kind would ask once more after the cut
    // body, and that request would fail by itself.
    const pending = check(cutShort, aService({ kind: 'google', baseUrl: null }));
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect(await pending).toEqual({ status: 'error', failure: 'unreachable' });
  });

  // Asked for the detailed list the service redirects; asked for the plain one it says nothing.
  test('a redirect before the deadline fired is unreachable once it has', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const redirectThenSilence: Route = (url, init) =>
      url.search === '' ? silent(url, init) : new Response(null, { status: 302 });
    const pending = check(redirectThenSilence);
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect(await pending).toEqual({ status: 'error', failure: 'unreachable' });
  });

  test('a service that cannot be reached is unreachable', async () => {
    const outcome = await check(() => Promise.reject(new TypeError('fetch failed')));
    expect(outcome).toEqual({ status: 'error', failure: 'unreachable' });
  });

  test.each([
    [402, '{"error":{"message":"Payment required"}}'],
    [429, '{"error":{"code":"insufficient_quota"}}'],
    [403, '{"error":{"message":"Add a payment method on the billing page"}}'],
  ])('an answer %i whose body says the account has no money is billing', async (status, body) => {
    expect(await check(answering(status, body))).toEqual({ status: 'error', failure: 'billing' });
  });

  test('an answer 302 is a redirect, and one of 300 a bad answer', async () => {
    expect(await check(answering(302, ''))).toEqual({ status: 'error', failure: 'redirected' });
    expect(await check(answering(300, ''))).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('a redirect whose page speaks of billing is a redirect', async () => {
    const outcome = await check(answering(302, '<a href="/billing">Found</a>'));
    expect(outcome).toEqual({ status: 'error', failure: 'redirected' });
  });

  // The clock is held below the deadline, so only an answer that did not wait for it is seen. The
  // list is asked for twice, and each redirect has a body of its own.
  test.each([
    ['breaks off', breaksOff],
    ['never ends', waits],
  ])('a redirect whose body %s is a redirect at once, its body let go', async (_, readOn) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const seen: SeenRequest[] = [];
    const onCancel = vi.fn();
    const onOutcome = vi.fn();
    const route: Route = () => new Response(onePieceThen(readOn, onCancel), { status: 302 });
    void checkService(aService(), masterKey, fakeFetch(route, seen)).then(onOutcome);
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1);
    expect(onOutcome.mock.calls).toEqual([[{ status: 'error', failure: 'redirected' }]]);
    expect(seen).toHaveLength(2);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  // A refusal nobody catches fails the run as an unhandled rejection.
  test('a redirect whose body refuses to be let go is a redirect', async () => {
    const onCancel = vi.fn(() => {
      throw new Error('the body cannot be let go');
    });
    const outcome = await check(
      () => new Response(onePieceThen(breaksOff, onCancel), { status: 302 }),
    );
    expect(outcome).toEqual({ status: 'error', failure: 'redirected' });
    expect(onCancel).toHaveBeenCalled();
  });

  test.each([401, 403])('an answer %i is a rejected key', async (status) => {
    const outcome = await check(answering(status, '{"error":"invalid key"}'));
    expect(outcome).toEqual({ status: 'error', failure: 'key_rejected' });
  });

  test.each([
    ['the reason in its details', GOOGLE_EXPIRED_KEY],
    ['its message alone', GOOGLE_INVALID_KEY],
  ])('a Google answer 400 that names a bad key by %s is a rejected key', async (_, error) => {
    const service = aService({ kind: 'google', baseUrl: null });
    const outcome = await check(answering(400, JSON.stringify({ error })), service);
    expect(outcome).toEqual({ status: 'error', failure: 'key_rejected' });
  });

  test('a Google answer 400 of another kind is a bad answer', async () => {
    const service = aService({ kind: 'google', baseUrl: null });
    const outcome = await check(
      answering(400, JSON.stringify({ error: GOOGLE_BAD_ARGUMENT })),
      service,
    );
    expect(outcome).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test.each([
    ['a failed answer', answering(500, 'internal error')],
    ['an answer that is not JSON', answering(200, 'not json')],
    ['an answer with no list', answering(200, '{"models":"none"}')],
    ['an answer of null', answering(200, 'null')],
  ])('%s is a bad answer', async (_, route) => {
    expect(await check(route)).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('a refused key the service then takes another way is ok', async () => {
    const service = aService({ kind: 'google', baseUrl: 'https://relay.example/v1beta' });
    const route: Route = (_url, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.authorization === undefined) {
        return new Response('{"error":"unauthorized"}', { status: 401 });
      }
      const model = { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] };
      return Response.json({ models: [model] });
    };
    const outcome = await check(route, service);
    expect(outcome).toMatchObject({ status: 'ok', models: [{ id: 'gemini-a' }] });
  });

  test('a failed answer an ok one came after is forgotten', async () => {
    const route: Route = (url) => {
      if (url.search !== '') {
        return new Response('{"error":{"message":"Payment required"}}', { status: 402 });
      }
      return new Response('not json', { status: 200 });
    };
    expect(await check(route)).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('every request carries a signal', async () => {
    const seen: SeenRequest[] = [];
    const service = aService({ kind: 'anthropic', baseUrl: null });
    const route: Route = (url) => {
      if (url.hostname !== 'api.anthropic.com') {
        return new Response('not found', { status: 404 });
      }
      return Response.json({ data: [{ id: 'claude-a' }], has_more: false });
    };
    await checkService(service, masterKey, fakeFetch(route, seen));
    expect(seen.length).toBeGreaterThan(1);
    for (const request of seen) {
      expect(request.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  // The check's deadline is fake here and never advanced, so only the request's own signal can end
  // it: a test that runs into its timeout says that signal was not heard.
  test("a request's own signal still ends it", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const own = new AbortController();
    listing.replacement = async (_provider, fetchImpl) => {
      const request = fetchImpl(`${ADDRESS}/models`, { signal: own.signal });
      own.abort();
      await request.catch(asUnreachable);
      return [];
    };
    expect(await check(silent)).toEqual({ status: 'error', failure: 'unreachable' });
  });

  test('a request with a signal of its own still ends at the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const own = new AbortController();
    listing.replacement = async (_provider, fetchImpl) => {
      await fetchImpl(`${ADDRESS}/models`, { signal: own.signal }).catch(asUnreachable);
      return [];
    };
    const pending = check(silent);
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect(await pending).toEqual({ status: 'error', failure: 'unreachable' });
    expect(own.signal.aborted).toBe(false);
  });
});

// OpenRouter answers its list to any key, a wrong one or none: only its key request tells.
describe('an OpenRouter service, whose list is public', () => {
  const OPENROUTER_REFUSAL = '{"error":{"message":"User not found.","code":401}}';

  function openRouter(keyRoute: Route, listRoute: Route = listing200([{ id: 'model-a' }])): Route {
    return (url, init) => {
      if (url.pathname.endsWith('/key')) {
        return keyRoute(url, init);
      }
      return listRoute(url, init);
    };
  }

  function isList(request: SeenRequest): boolean {
    return request.url.pathname.endsWith('/models');
  }

  function checkOpenRouter(route: Route, seen: SeenRequest[] = []) {
    const service = aService({ kind: 'openrouter', baseUrl: null });
    return checkService(service, masterKey, fakeFetch(route, seen));
  }

  test('asks about its key, then for the list', async () => {
    const seen: SeenRequest[] = [];
    const route = openRouter(() => Response.json({ data: { label: 'key' } }));
    const outcome = await checkOpenRouter(route, seen);
    expect(outcome).toMatchObject({ status: 'ok', models: [{ id: 'model-a' }] });
    expect(seen[0]?.url.href).toBe('https://openrouter.ai/api/v1/key');
    const headers = seen[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.authorization).toBe(`Bearer ${SERVICE_KEY}`);
    expect(seen.slice(1).some(isList)).toBe(true);
  });

  test('a key it refuses is rejected, and the list is never asked', async () => {
    const seen: SeenRequest[] = [];
    const route = openRouter(answering(401, OPENROUTER_REFUSAL));
    const outcome = await checkOpenRouter(route, seen);
    expect(outcome).toEqual({ status: 'error', failure: 'key_rejected' });
    expect(seen.filter(isList)).toEqual([]);
  });

  test('a key answer that says the account has no money is billing', async () => {
    const route = openRouter(answering(402, '{"error":{"message":"Payment required"}}'));
    expect(await checkOpenRouter(route)).toEqual({ status: 'error', failure: 'billing' });
  });

  test('a key answer 500 is a bad answer', async () => {
    const route = openRouter(answering(500, 'internal error'));
    expect(await checkOpenRouter(route)).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('no key answer by the deadline is unreachable', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = checkOpenRouter(openRouter(silent));
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect(await pending).toEqual({ status: 'error', failure: 'unreachable' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a key it takes, with a failed list, is a bad answer', async () => {
    const keyTaken = () => Response.json({ data: {} });
    const route = openRouter(keyTaken, answering(500, 'internal error'));
    expect(await checkOpenRouter(route)).toEqual({ status: 'error', failure: 'bad_response' });
  });

  test('an OpenAI-compatible service is asked no key request', async () => {
    const seen: SeenRequest[] = [];
    await checkService(aService(), masterKey, fakeFetch(listing200([{ id: 'model-a' }]), seen));
    expect(seen.some((request) => request.url.pathname.endsWith('/key'))).toBe(false);
  });
});
