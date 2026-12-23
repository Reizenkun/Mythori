import { randomUUIDv7 } from 'node:crypto';
import {
  KEY_CHARACTERS_MESSAGE,
  KEY_FOR_NEW_ADDRESS_MESSAGE,
  KEY_WITH_ADDRESS_MESSAGE,
} from '@mythori/shared/schemas/model-services.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ModelService } from '@mythori/shared/types/model-services.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import {
  modelChoices,
  modelServiceModels,
  modelServices,
  roleHolds,
  workspaces,
} from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import { decryptServiceKey, encryptServiceKey, randomMasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../model-layer/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../test-database/index.ts';
import type { ServiceStub } from '../../test-service/index.ts';
import { startServiceStub } from '../../test-service/index.ts';
import { modelServicesRoutes } from '../routes.ts';
import { addService, findService } from '../store/services.ts';

// Shaped like a service's key, so an answer that sends one back shows.
const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
const SECOND_KEY = 'sk-test-9876543210zyxwvutsrqp-mnop';
const WRONG_KEY = 'sk-test-wrong-key-00000000000-bad1';
// Two pasted lines each. An answer writes a line feed as an escape, so each line is looked for too.
const TWO_LINE_KEY = 'sk-test-first-line-000\nsk-test-second-line-000';
const CHANGED_TWO_LINE_KEY = 'sk-test-third-line-111\nsk-test-fourth-line-111';
const KEYS = [
  SERVICE_KEY,
  SECOND_KEY,
  WRONG_KEY,
  TWO_LINE_KEY,
  ...TWO_LINE_KEY.split('\n'),
  CHANGED_TWO_LINE_KEY,
  ...CHANGED_TWO_LINE_KEY.split('\n'),
];
// The field under which Elysia's own answer sends a rejected part back.
const ECHO_FIELD = 'found';
const CIPHER_PREFIX = 'v1:';
const SERVICES = '/api/model-services';
const OUTSIDE_ADDRESS = 'http://192.168.1.20:8080/v1';
const STUB_MODELS = [
  { id: 'model-b', name: 'Model B' },
  { id: 'model-a', name: 'Model A', context_length: 8192 },
];

interface Answer {
  status: number;
  text: string;
}

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let userId: string;
let stub: ServiceStub | undefined;
let app: AnyElysia;
const masterKey = randomMasterKey();
const answerTexts: string[] = [];
/** What the routes told of the holds their changes removed. */
const lifted: { workspaceId: string; fields: readonly ModelField[] }[] = [];

/** Sends a request to the routes; every answer's text is kept for the last test. */
async function send(method: string, path: string, body?: unknown): Promise<Answer> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await app.handle(new Request(`http://localhost${path}`, init));
  const text = await response.text();
  answerTexts.push(text);
  return { status: response.status, text };
}

function bodyOf<T>(answer: Answer): T {
  return JSON.parse(answer.text) as T;
}

function theStub(): ServiceStub {
  if (stub === undefined) {
    throw new Error('the service stub did not start');
  }
  return stub;
}

function stubService(fields: Record<string, unknown> = {}) {
  const input = {
    name: 'stub',
    kind: 'openai-compatible',
    baseUrl: theStub().baseUrl,
    apiKey: SERVICE_KEY,
  };
  return { ...input, ...fields };
}

async function created(fields: Record<string, unknown> = {}): Promise<ModelService> {
  const answer = await send('POST', SERVICES, stubService(fields));
  expect(answer.status).toBe(200);
  return bodyOf<ModelService>(answer);
}

async function checked(id: string): Promise<ModelService> {
  const answer = await send('POST', `${SERVICES}/${id}/check`);
  expect(answer.status).toBe(200);
  return bodyOf<ModelService>(answer);
}

async function storedModelIds(id: string): Promise<string[]> {
  const answer = await send('GET', `${SERVICES}/${id}/models`);
  expect(answer.status).toBe(200);
  return bodyOf<ModelInfo[]>(answer).map((model) => model.id);
}

function errorCodeOf(answer: Answer): string {
  return bodyOf<{ error: { code: string } }>(answer).error.code;
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  userId = database.userId;
  stub = await startServiceStub({ apiKey: SERVICE_KEY, models: STUB_MODELS });
  const holdsLifted = (ofWorkspace: string, fields: readonly ModelField[]): void => {
    lifted.push({ workspaceId: ofWorkspace, fields });
  };
  const access = () => ({ db, workspaceId, masterKey, holdsLifted });
  app = new Elysia().use(invalidRequestAnswer()).use(modelServicesRoutes(access));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await stub?.close();
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

describe('a service with a key, end to end', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  let service: ModelService;

  test('the answer to a new service holds the last four characters of the key, and no more', async () => {
    const answer = await send('POST', SERVICES, stubService());
    expect(answer.status).toBe(200);
    service = bodyOf<ModelService>(answer);
    expect(service).toMatchObject({ keyHint: 'wxyz', status: 'unchecked' });
    expect(answer.text).not.toContain(SERVICE_KEY);
    expect(answer.text).not.toContain(CIPHER_PREFIX);
    expect(answer.text).not.toContain('keyCipher');
  });

  test('the stored key is encrypted, and reads back as the key', async () => {
    const row = await findService(db, workspaceId, service.id);
    const cipher = row?.keyCipher ?? '';
    expect(cipher.startsWith(CIPHER_PREFIX)).toBe(true);
    expect(decryptServiceKey(masterKey, cipher)).toBe(SERVICE_KEY);
    expect(JSON.stringify(row)).not.toContain(SERVICE_KEY);
  });

  test('the check is ok, and the service got the key', async () => {
    const requestsBefore = theStub().requests.length;
    expect(await checked(service.id)).toMatchObject({ status: 'ok', statusDetail: null });
    const requests = theStub().requests.slice(requestsBefore);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.authorization).toBe(`Bearer ${SERVICE_KEY}`);
    }
  });

  test("the stored models are the service's, with the list's version", async () => {
    const answer = await send('GET', `${SERVICES}/${service.id}/models`);
    const models = bodyOf<ModelInfo[]>(answer);
    expect(models.map((model) => [model.id, model.name])).toEqual([
      ['model-a', 'Model A'],
      ['model-b', 'Model B'],
    ]);
    expect(models[0]?.contextLength).toBe(8192);
    const rows = await db
      .select()
      .from(modelServiceModels)
      .where(eq(modelServiceModels.serviceId, service.id));
    expect(rows.map((row) => row.listVersion)).toEqual([MODEL_LIST_VERSION, MODEL_LIST_VERSION]);
  });

  test('a rejected request that carries the key answers 422 without it', async () => {
    const answer = await send('POST', SERVICES, stubService({ name: 5 }));
    expect(answer.status).toBe(422);
    expect(bodyOf<{ error: { on: string } }>(answer).error.on).toBe('body');
    expect(answer.text).not.toContain(SERVICE_KEY);
    expect(answer.text).not.toContain(ECHO_FIELD);
  });

  test('a key with a line feed inside is refused at the key, new or changed, and nothing is written', async () => {
    const before = await findService(db, workspaceId, service.id);
    const servicesBefore = await db.$count(modelServices);
    const change = { apiKey: CHANGED_TWO_LINE_KEY, baseUrl: service.baseUrl };
    const answers = [
      await send('POST', SERVICES, stubService({ apiKey: TWO_LINE_KEY })),
      await send('PATCH', `${SERVICES}/${service.id}`, change),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(422);
      expect(bodyOf(answer)).toEqual({
        error: {
          code: 'request.invalid',
          on: 'body',
          issues: [{ path: 'apiKey', message: KEY_CHARACTERS_MESSAGE }],
        },
      });
    }
    expect(await db.$count(modelServices)).toBe(servicesBefore);
    expect(await findService(db, workspaceId, service.id)).toEqual(before);
  });

  test('a key the service refuses fails the check, and the last good list stays', async () => {
    const change = { apiKey: WRONG_KEY, baseUrl: service.baseUrl };
    expect((await send('PATCH', `${SERVICES}/${service.id}`, change)).status).toBe(200);
    expect(await checked(service.id)).toMatchObject({
      status: 'error',
      statusDetail: 'key_rejected',
    });
    expect(await storedModelIds(service.id)).toEqual(['model-a', 'model-b']);
  });
});

describe('a check that fails', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a service that is gone is unreachable', async () => {
    const closed = await startServiceStub({ apiKey: null, models: [] });
    await closed.close();
    const service = await created({ baseUrl: closed.baseUrl });
    expect(await checked(service.id)).toMatchObject({
      status: 'error',
      statusDetail: 'unreachable',
    });
  });

  test('a key encrypted with another master key is unreadable, and nothing is sent', async () => {
    const row = await addService(db, workspaceId, {
      name: 'other master key',
      kind: 'openai-compatible',
      baseUrl: theStub().baseUrl,
      key: encryptServiceKey(randomMasterKey(), SERVICE_KEY),
      structuredMode: null,
    });
    const requestsBefore = theStub().requests.length;
    expect(await checked(row.id)).toMatchObject({
      status: 'error',
      statusDetail: 'key_unreadable',
    });
    expect(theStub().requests.length).toBe(requestsBefore);
  });
});

describe('a change of a service', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  async function changed(id: string, update: unknown): Promise<ModelService> {
    const answer = await send('PATCH', `${SERVICES}/${id}`, update);
    expect(answer.status).toBe(200);
    return bodyOf<ModelService>(answer);
  }

  test('a rename keeps the status', async () => {
    const service = await created();
    await checked(service.id);
    expect(await changed(service.id, { name: 'renamed' })).toMatchObject({
      name: 'renamed',
      status: 'ok',
    });
  });

  test('a new key with the stored address changes the hint and makes the service unchecked', async () => {
    const service = await created();
    await checked(service.id);
    const answer = await changed(service.id, { apiKey: SECOND_KEY, baseUrl: service.baseUrl });
    expect(answer).toMatchObject({ keyHint: 'mnop', status: 'unchecked', checkedAt: null });
  });

  // A key goes only to the address its giver named: the server cannot know which address a key
  // sent alone was meant for, as the stored one may have moved since the giver read it.
  test('a key alone is refused, and nothing is written', async () => {
    const service = await created();
    await checked(service.id);
    const before = await findService(db, workspaceId, service.id);
    const answer = await send('PATCH', `${SERVICES}/${service.id}`, { apiKey: SECOND_KEY });
    expect(answer.status).toBe(422);
    expect(bodyOf(answer)).toEqual({
      error: {
        code: 'request.invalid',
        on: 'body',
        issues: [{ path: 'baseUrl', message: KEY_WITH_ADDRESS_MESSAGE }],
      },
    });
    expect(await findService(db, workspaceId, service.id)).toEqual(before);
  });

  test('a key given for an address the service has moved from takes that address back', async () => {
    const service = await created();
    const firstAddress = service.baseUrl;
    await changed(service.id, { baseUrl: OUTSIDE_ADDRESS, apiKey: WRONG_KEY });
    const answer = await changed(service.id, { apiKey: SECOND_KEY, baseUrl: firstAddress });
    expect(answer).toMatchObject({ baseUrl: firstAddress, keyHint: 'mnop' });
    const row = await findService(db, workspaceId, service.id);
    expect(row?.baseUrl).toBe(firstAddress);
    expect(decryptServiceKey(masterKey, row?.keyCipher ?? '')).toBe(SECOND_KEY);
  });

  test('a key set to null leaves the service with no key', async () => {
    const service = await created();
    const answer = await changed(service.id, { apiKey: null });
    expect(answer).toMatchObject({ keyHint: null, status: 'unchecked' });
    const row = await findService(db, workspaceId, service.id);
    expect(row).toMatchObject({ keyCipher: null, keyHint: null });
  });

  // A stored key goes only to the address it was given for: one who may change a service but
  // never sees its key cannot send it to an address of their own.
  test.each([
    ['another address', 'openai-compatible', OUTSIDE_ADDRESS],
    ['the default address of its kind', 'openai', null],
  ])(
    'a service with a key is refused %s without the key, and nothing is written',
    async (_, kind, baseUrl) => {
      const service = await created({ kind });
      await checked(service.id);
      const before = await findService(db, workspaceId, service.id);
      expect(before?.status).toBe('ok');
      const answer = await send('PATCH', `${SERVICES}/${service.id}`, { baseUrl });
      expect(answer.status).toBe(422);
      expect(bodyOf(answer)).toEqual({
        error: {
          code: 'request.invalid',
          on: 'body',
          issues: [{ path: 'apiKey', message: KEY_FOR_NEW_ADDRESS_MESSAGE }],
        },
      });
      expect(await findService(db, workspaceId, service.id)).toEqual(before);
    },
  );

  test('a new address with a key is taken, and makes the service unchecked', async () => {
    const service = await created();
    await checked(service.id);
    const answer = await changed(service.id, { baseUrl: OUTSIDE_ADDRESS, apiKey: SECOND_KEY });
    expect(answer).toMatchObject({
      baseUrl: OUTSIDE_ADDRESS,
      keyHint: 'mnop',
      status: 'unchecked',
    });
  });

  test('the stored address again needs no key', async () => {
    const service = await created();
    const answer = await changed(service.id, { baseUrl: service.baseUrl });
    expect(answer).toMatchObject({ baseUrl: service.baseUrl, keyHint: 'wxyz' });
  });

  test('a service with no key takes a new address alone', async () => {
    const service = await created({ apiKey: null });
    const answer = await changed(service.id, { baseUrl: OUTSIDE_ADDRESS });
    expect(answer).toMatchObject({ baseUrl: OUTSIDE_ADDRESS, keyHint: null });
  });

  test('a new address with the key emptied is taken, and leaves no key', async () => {
    const service = await created();
    const answer = await changed(service.id, { baseUrl: OUTSIDE_ADDRESS, apiKey: null });
    expect(answer).toMatchObject({ baseUrl: OUTSIDE_ADDRESS, keyHint: null });
    const row = await findService(db, workspaceId, service.id);
    expect(row).toMatchObject({ keyCipher: null, keyHint: null });
  });

  test('an empty change is refused', async () => {
    const service = await created();
    const answer = await send('PATCH', `${SERVICES}/${service.id}`, {});
    expect(answer.status).toBe(422);
    expect(errorCodeOf(answer)).toBe('request.invalid');
  });

  test('an OpenAI-compatible service cannot lose its address', async () => {
    const service = await created();
    const answer = await send('PATCH', `${SERVICES}/${service.id}`, { baseUrl: null });
    expect(answer.status).toBe(422);
    expect(bodyOf(answer)).toEqual({
      error: {
        code: 'request.invalid',
        on: 'body',
        issues: [{ path: 'baseUrl', message: 'This kind of service needs an address.' }],
      },
    });
    expect((await findService(db, workspaceId, service.id))?.baseUrl).toBe(service.baseUrl);
  });

  test('a service of its own default address may lose the one it was given', async () => {
    const service = await created({ kind: 'openai', baseUrl: OUTSIDE_ADDRESS });
    const answer = await changed(service.id, { baseUrl: null, apiKey: SERVICE_KEY });
    expect(answer).toMatchObject({ baseUrl: null });
  });

  test('an unknown id is not found, and a malformed one is refused', async () => {
    const unknown = await send('PATCH', `${SERVICES}/${randomUUIDv7()}`, { name: 'x' });
    expect(unknown.status).toBe(404);
    expect(errorCodeOf(unknown)).toBe('service.not_found');
    const malformed = await send('PATCH', `${SERVICES}/not-an-id`, { name: 'x' });
    expect(malformed.status).toBe(422);
    expect(bodyOf<{ error: { on: string } }>(malformed).error.on).toBe('params');
  });
});

describe('the holds of the fields that chose the service', {
  timeout: TEST_DATABASE_TIMEOUT_MS,
}, () => {
  beforeEach(async () => {
    await db.delete(roleHolds);
    await db.delete(modelChoices);
    lifted.splice(0);
  }, TEST_ROWS_TIMEOUT_MS);

  /** Two fields that chose the service, each with a hold. */
  async function held({ id: serviceId }: ModelService): Promise<void> {
    const fields = (['strong', 'junior'] as const).map((field) => ({ workspaceId, field }));
    const choice = { serviceId, modelId: 'model-a' };
    await db.insert(modelChoices).values(fields.map((field) => ({ ...field, ...choice })));
    await db.insert(roleHolds).values(fields.map((field) => ({ ...field, reason: 'timeout' })));
  }

  test.each([
    ['a new address alone', null, { baseUrl: OUTSIDE_ADDRESS }],
    ['the key taken away', SERVICE_KEY, { apiKey: null }],
  ])('%s: both are told, once', async (_, apiKey, update) => {
    const service = await created({ apiKey });
    await held(service);
    expect((await send('PATCH', `${SERVICES}/${service.id}`, update)).status).toBe(200);
    expect(lifted).toEqual([{ workspaceId, fields: ['junior', 'strong'] }]);
  });

  test('are not told when none was removed', async () => {
    const chosen = await created();
    const free = await created();
    await held(chosen);
    const answers = [
      await send('PATCH', `${SERVICES}/${chosen.id}`, { name: 'renamed' }),
      await send('PATCH', `${SERVICES}/${free.id}`, { apiKey: null }),
      await send('PATCH', `${SERVICES}/${randomUUIDv7()}`, { apiKey: null }),
      await send('PATCH', `${SERVICES}/${chosen.id}`, { baseUrl: OUTSIDE_ADDRESS }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 404, 422]);
    expect(lifted).toEqual([]);
  });
});

describe('a removal of a service', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a service no field has chosen is removed', async () => {
    const service = await created();
    const answer = await send('DELETE', `${SERVICES}/${service.id}`);
    expect(answer.status).toBe(200);
    expect(bodyOf(answer)).toEqual({ ok: true });
    const listed = bodyOf<ModelService[]>(await send('GET', SERVICES));
    expect(listed.map((item) => item.id)).not.toContain(service.id);
  });

  test('a chosen service is kept until its choice is cleared; a second removal is not found', async () => {
    const service = await created();
    await db
      .insert(modelChoices)
      .values({ workspaceId, field: 'middle', serviceId: service.id, modelId: 'model-a' });
    const refused = await send('DELETE', `${SERVICES}/${service.id}`);
    expect(refused.status).toBe(409);
    expect(bodyOf(refused)).toEqual({ error: { code: 'service.in_use', fields: ['middle'] } });
    await db
      .update(modelChoices)
      .set({ serviceId: null, modelId: null })
      .where(eq(modelChoices.serviceId, service.id));
    expect((await send('DELETE', `${SERVICES}/${service.id}`)).status).toBe(200);
    const again = await send('DELETE', `${SERVICES}/${service.id}`);
    expect(again.status).toBe(404);
    expect(errorCodeOf(again)).toBe('service.not_found');
  });
});

describe('the services of the workspace', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test("another workspace's service is not listed, and not found by its id", async () => {
    const otherWorkspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
    const theirs = await addService(db, otherWorkspaceId, {
      name: 'theirs',
      kind: 'openai-compatible',
      baseUrl: theStub().baseUrl,
      key: null,
      structuredMode: null,
    });
    const listed = bodyOf<ModelService[]>(await send('GET', SERVICES));
    expect(listed.map((item) => item.id)).not.toContain(theirs.id);
    const path = `${SERVICES}/${theirs.id}`;
    const answers = [
      await send('PATCH', path, { name: 'mine now' }),
      await send('DELETE', path),
      await send('POST', `${path}/check`),
      await send('GET', `${path}/models`),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 404]);
    expect(await findService(db, otherWorkspaceId, theirs.id)).toEqual(theirs);
  });

  test('an address of plain http to another machine is flagged; the local one is not', async () => {
    const outside = await created({ baseUrl: OUTSIDE_ADDRESS });
    expect(outside.isPlainHttpOutside).toBe(true);
    const local = await created();
    expect(local.isPlainHttpOutside).toBe(false);
  });

  test('a service never checked has no models', async () => {
    const service = await created();
    expect(await storedModelIds(service.id)).toEqual([]);
  });

  test('the list holds every service of the workspace as a card', async () => {
    const services = await db
      .select({ id: modelServices.id })
      .from(modelServices)
      .where(eq(modelServices.workspaceId, workspaceId));
    const listed = bodyOf<ModelService[]>(await send('GET', SERVICES));
    expect(listed.map((item) => item.id).sort()).toEqual(services.map((row) => row.id).sort());
    for (const item of listed) {
      expect(item).not.toHaveProperty('keyCipher');
    }
  });
});

describe('an OpenRouter service at an address whose list is public', {
  timeout: TEST_DATABASE_TIMEOUT_MS,
}, () => {
  let publicStub: ServiceStub | undefined;

  beforeAll(async () => {
    publicStub = await startServiceStub({
      apiKey: SERVICE_KEY,
      models: STUB_MODELS,
      isListPublic: true,
    });
  });

  afterAll(async () => {
    await publicStub?.close();
  });

  function thePublicStub(): ServiceStub {
    if (publicStub === undefined) {
      throw new Error('the stub with a public list did not start');
    }
    return publicStub;
  }

  async function checkedPaths(apiKey: string): Promise<{ service: ModelService; paths: string[] }> {
    const stub = thePublicStub();
    const service = await created({ kind: 'openrouter', baseUrl: stub.baseUrl, apiKey });
    const requestsBefore = stub.requests.length;
    const answer = await checked(service.id);
    const paths = stub.requests.slice(requestsBefore).map((request) => request.path);
    return { service: answer, paths };
  }

  test('a wrong key is rejected before the list is asked, and no model is stored', async () => {
    const { service, paths } = await checkedPaths(WRONG_KEY);
    expect(service).toMatchObject({ status: 'error', statusDetail: 'key_rejected' });
    expect(paths).toEqual(['/v1/key']);
    const models = eq(modelServiceModels.serviceId, service.id);
    expect(await db.$count(modelServiceModels, models)).toBe(0);
  });

  test('the right key is asked about first, and then the list is stored', async () => {
    const { service, paths } = await checkedPaths(SERVICE_KEY);
    expect(service).toMatchObject({ status: 'ok' });
    expect(paths[0]).toBe('/v1/key');
    expect(paths).toContain('/v1/models?detailed=true');
    expect(await storedModelIds(service.id)).toEqual(['model-a', 'model-b']);
  });
});

describe('every answer of this file', () => {
  // The last test: it reads the answers all the tests above got.
  test('held no service key', () => {
    expect(answerTexts.length).toBeGreaterThan(0);
    for (const text of answerTexts) {
      for (const key of KEYS) {
        expect(text).not.toContain(key);
      }
    }
  });
});
