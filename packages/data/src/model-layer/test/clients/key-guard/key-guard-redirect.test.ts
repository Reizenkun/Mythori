import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { keyGuardedFetch } from '../../../clients/key-guard.ts';
import { confirmKey, listModels, ModelListError } from '../../../clients/model-list.ts';
import { createLanguageModel } from '../../../clients/provider-factory.ts';
import { structuredCall } from '../../../clients/structured-call.ts';
import { resetGates } from '../../../tools/service-gate.ts';
import type { ProviderConfig, ProviderKind } from '../../../types/provider-factory.ts';

// A service that redirects to another site, over real HTTP: the key stays with the service.

// A made-up key, shaped like a service's.
const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
const LOOPBACK_HOST = '127.0.0.1';
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const MOVED_PATH = '/moved';

const CALL_LIMIT_MS = 30_000;
const TEST_TIMEOUT_MS = 40_000;
const CLOSE_LIMIT_MS = 10_000;

interface Site {
  server: Server;
  origin: string;
  requests: { path: string; headers: IncomingHttpHeaders }[];
}

interface SiteAnswer {
  status: number;
  location?: string;
}

const sites: Site[] = [];
let other: Site;
let service: Site;

/** A site on a free port of 127.0.0.1 that answers by the path and records every request. */
function startSite(answer: (path: string) => SiteAnswer): Promise<Site> {
  const requests: Site['requests'] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    requests.push({ path, headers: request.headers });
    const { status, location } = answer(path);
    response.writeHead(status, {
      'content-type': 'application/json',
      ...(location === undefined ? {} : { location }),
    });
    response.end('{"data":[],"models":[]}');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: 0, host: LOOPBACK_HOST }, () => {
      server.off('error', reject);
      // A server listening on a TCP port always gives its address as an object.
      const { port } = server.address() as AddressInfo;
      const site = { server, origin: `http://${LOOPBACK_HOST}:${port}`, requests };
      sites.push(site);
      resolve(site);
    });
  });
}

function closed(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`a server did not close in ${CLOSE_LIMIT_MS} ms`)),
      CLOSE_LIMIT_MS,
    );
    server.close((error) => {
      clearTimeout(timer);
      if (error === undefined) resolve();
      else reject(error);
    });
    // After close(), not before: a connection taken between the two would hold the close.
    server.closeAllConnections();
  });
}

/** The service's answer: `/307/...` goes to the other site with that status, `/same/...` to a path of its own. */
function redirectOf(path: string): SiteAnswer {
  if (path.startsWith(MOVED_PATH)) return { status: 200 };
  if (path.startsWith('/same/')) return { status: 302, location: `${MOVED_PATH}${path}` };
  return { status: Number(path.split('/')[1]), location: `${other.origin}${path}` };
}

function providerAt(kind: ProviderKind, path: string): ProviderConfig {
  return { kind, name: 'redirecting', baseUrl: `${service.origin}${path}`, apiKey: KEY };
}

async function expectListError(asked: Promise<unknown>): Promise<void> {
  const error = await asked.catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ModelListError);
}

function expectNothingLeftTheService(): void {
  expect(service.requests.length).toBeGreaterThan(0);
  expect(other.requests).toEqual([]);
}

beforeAll(async () => {
  other = await startSite(() => ({ status: 200 }));
  service = await startSite(redirectOf);
}, TEST_TIMEOUT_MS);

beforeEach(() => {
  resetGates();
  for (const site of sites) site.requests.length = 0;
});

afterAll(async () => {
  const listening = sites.filter((site) => site.server.listening);
  await Promise.all(listening.map((site) => closed(site.server)));
}, 2 * CLOSE_LIMIT_MS);

describe('a redirect to another site', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each(REDIRECT_STATUSES)('%i comes back as the answer', async (status) => {
    const guarded = keyGuardedFetch(fetch, KEY);
    const response = await guarded?.(`${service.origin}/${status}/v1`, {
      headers: { 'x-api-key': KEY },
      signal: AbortSignal.timeout(CALL_LIMIT_MS),
    });
    await response?.arrayBuffer();
    expect(response?.status).toBe(status);
    expectNothingLeftTheService();
  });

  test.each(serviceKind.options)('is not followed by the list of %s', async (kind) => {
    await expectListError(listModels(providerAt(kind, '/307/v1')));
    expectNothingLeftTheService();
  });

  test('is not followed by the key request of openrouter', async () => {
    await expectListError(confirmKey(providerAt('openrouter', '/307/v1')));
    expectNothingLeftTheService();
  });

  test.each(serviceKind.options)('is not followed by a call of %s, and says so', async (kind) => {
    const model = createLanguageModel('service-a', providerAt(kind, '/307/v1'), 'model-a');
    const result = await structuredCall({
      model,
      system: 'Translate each line.',
      user: '1. one',
      schema: translationChunkOutput,
      structured: 'prompt',
      timeoutMs: CALL_LIMIT_MS,
    });
    expect(result).toMatchObject({
      kind: 'failed',
      classified: {
        errorClass: 'fatal_config',
        detail:
          'HTTP 307: the service answered with a redirect, which a request that carries a key does not follow',
      },
    });
    expectNothingLeftTheService();
  });

  // The rows above mean something only while this holds.
  test('is followed with the key by a plain fetch', async () => {
    const response = await fetch(`${service.origin}/307/v1`, {
      headers: { 'x-api-key': KEY },
      signal: AbortSignal.timeout(CALL_LIMIT_MS),
    });
    await response.arrayBuffer();
    expect(other.requests.map((request) => request.headers['x-api-key'])).toEqual([KEY]);
  });
});

test(
  'a redirect to another path of the service is not followed either',
  async () => {
    await expectListError(listModels(providerAt('openai-compatible', '/same/v1')));
    const paths = service.requests.map((request) => request.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => path.startsWith(MOVED_PATH))).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);
