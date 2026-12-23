import { randomUUIDv7 } from 'node:crypto';
import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelChoiceParams, ModelField } from '@mythori/shared/types/model-choices.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  modelChoices,
  modelServiceModels,
  modelServices,
  workspaces,
} from '../../../database/index.ts';
import { encryptServiceKey, KeyUnreadableError, randomMasterKey } from '../../../keys/index.ts';
import type { ModelInfo } from '../../../model-layer/index.ts';
import {
  gateKeys,
  gateOf,
  MODEL_LIST_VERSION,
  resetGates,
  structuredCall,
} from '../../../model-layer/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import { startServiceStub } from '../../../test-service/index.ts';
import { setChoice } from '../../store/choices.ts';
import { resolveModel } from '../../store/resolve-model.ts';
import type { ResolvedModel } from '../../types/model-choices.ts';

// Shaped like a service's key, so a gate's key that holds one shows.
const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
// The call's own limit ends first, so a call that hangs fails by its class and not by the test's:
// it is under the timeout of the describe below.
const PATIENT_CALL_LIMIT_MS = 30_000;
const masterKey = randomMasterKey();
const ciphers: string[] = [];

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;

/** A service with a key, as the services' part stores it. */
async function aService(ofWorkspace: string = workspaceId): Promise<string> {
  const id = randomUUIDv7();
  const key = encryptServiceKey(masterKey, SERVICE_KEY);
  ciphers.push(key.cipher);
  await db.insert(modelServices).values({
    id,
    workspaceId: ofWorkspace,
    name: 'service',
    kind: 'openai',
    keyCipher: key.cipher,
    keyHint: key.hint,
  });
  return id;
}

/** An OpenAI-compatible service at `baseUrl`, with a key, as the services' part stores it. */
async function aServiceAt(baseUrl: string, serviceKey: string = SERVICE_KEY): Promise<string> {
  const id = randomUUIDv7();
  const key = encryptServiceKey(masterKey, serviceKey);
  await db.insert(modelServices).values({
    id,
    workspaceId,
    name: 'stub',
    kind: 'openai-compatible',
    baseUrl,
    keyCipher: key.cipher,
    keyHint: key.hint,
  });
  return id;
}

/** The service's list as a check stores it: each model's id in its row, the rest in its info. */
async function storeList(serviceId: string, models: ModelInfo[]): Promise<void> {
  const rows = models.map(({ id, ...info }) => ({
    serviceId,
    modelId: id,
    info,
    listVersion: MODEL_LIST_VERSION,
    fetchedAt: new Date(),
  }));
  await db.insert(modelServiceModels).values(rows);
}

async function choose(
  field: ModelField,
  serviceId: string,
  modelId: string,
  params: ModelChoiceParams = {},
  ofWorkspace: string = workspaceId,
): Promise<void> {
  const outcome = await setChoice(db, ofWorkspace, field, { serviceId, modelId, params });
  expect(outcome.kind).toBe('set');
}

async function resolved(field: ModelField): Promise<ResolvedModel> {
  const model = await resolveModel(db, masterKey, workspaceId, field);
  if (model === null) {
    throw new Error(`the field ${field} resolved to no model`);
  }
  return model;
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: database.userId });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  resetGates();
  await db.delete(modelChoices);
  await db.delete(modelServices);
}, TEST_ROWS_TIMEOUT_MS);

describe('resolveModel', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a field never chosen resolves to no model', async () => {
    expect(await resolveModel(db, masterKey, workspaceId, 'middle')).toBeNull();
  });

  test('a cleared field resolves to no model', async () => {
    await choose('middle', await aService(), 'model-a');
    const outcome = await setChoice(db, workspaceId, 'middle', {
      serviceId: null,
      modelId: null,
      params: {},
    });
    expect(outcome.kind).toBe('set');
    expect(await resolveModel(db, masterKey, workspaceId, 'middle')).toBeNull();
  });

  test('each of the five fields resolves to its own model, with its settings', async () => {
    const serviceId = await aService();
    for (const field of modelField.options) {
      await choose(field, serviceId, `model-${field}`, { callsAtOnce: 2 });
    }
    for (const field of modelField.options) {
      const model = await resolved(field);
      expect(model).toMatchObject({
        serviceId,
        modelId: `model-${field}`,
        model: { modelId: `model-${field}` },
        callsAtOnce: 2,
      });
    }
  });

  test('two models of one service each have a gate of their own', async () => {
    const serviceId = await aService();
    await choose('junior', serviceId, 'model-a');
    await choose('strong', serviceId, 'model-b');
    const junior = gateOf((await resolved('junior')).model);
    expect(junior).not.toBeNull();
    expect(gateOf((await resolved('strong')).model)).not.toBe(junior);
  });

  test('two fields on one model of one service share its gate', async () => {
    const serviceId = await aService();
    await choose('junior', serviceId, 'model-a');
    await choose('strong', serviceId, 'model-a');
    const junior = gateOf((await resolved('junior')).model);
    expect(junior).not.toBeNull();
    expect(gateOf((await resolved('strong')).model)).toBe(junior);
  });

  test('one model id on two services has a gate on each', async () => {
    await choose('junior', await aService(), 'model-a');
    await choose('strong', await aService(), 'model-a');
    const junior = gateOf((await resolved('junior')).model);
    expect(junior).not.toBeNull();
    expect(gateOf((await resolved('strong')).model)).not.toBe(junior);
  });

  test('no gate is known by the key of its service, or by the cipher the key is stored in', async () => {
    await choose('middle', await aService(), 'model-a');
    await resolved('middle');
    const keys = gateKeys();
    expect(keys).toHaveLength(1);
    expect(ciphers.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain(SERVICE_KEY);
      for (const cipher of ciphers) {
        expect(key).not.toContain(cipher);
      }
    }
  });

  test("a model in the service's list costs the list's prices; one outside it, an unknown price", async () => {
    const serviceId = await aService();
    const pricing = { input: 0.5, output: 1.5, cacheRead: 0.05 };
    await storeList(serviceId, [
      {
        id: 'model-a',
        name: 'Model A',
        contextLength: 8192,
        maxOutputTokens: null,
        pricing,
        subscription: null,
        serviceTiers: null,
      },
    ]);
    await choose('junior', serviceId, 'model-a');
    await choose('strong', serviceId, 'model-b');
    expect((await resolved('junior')).pricing).toEqual(pricing);
    expect((await resolved('strong')).pricing).toBeNull();
  });

  test("another workspace's choice is not resolved", async () => {
    const theirs = await aService(otherWorkspaceId);
    await choose('middle', theirs, 'model-a', {}, otherWorkspaceId);
    expect(await resolveModel(db, masterKey, workspaceId, 'middle')).toBeNull();
    expect(await resolveModel(db, masterKey, otherWorkspaceId, 'middle')).not.toBeNull();
  });

  test('a new choice of the field is the model the next resolve gives', async () => {
    const serviceId = await aService();
    await choose('middle', serviceId, 'model-a');
    expect((await resolved('middle')).modelId).toBe('model-a');
    await choose('middle', serviceId, 'model-b', { temperature: null });
    expect(await resolved('middle')).toMatchObject({ modelId: 'model-b', temperature: null });
  });

  test('a stored key a request header cannot carry is refused as unreadable', async () => {
    const serviceId = await aServiceAt('http://127.0.0.1:9/v1', `sk-canary\n${SERVICE_KEY}`);
    await choose('middle', serviceId, 'model-a');
    await expect(resolveModel(db, masterKey, workspaceId, 'middle')).rejects.toBeInstanceOf(
      KeyUnreadableError,
    );
  });

  test('a resolved model reaches its service with the stored key, asking for the chosen model', async () => {
    const data = { items: [{ n: 1, text: '字 жзи αβγ' }] };
    const stub = await startServiceStub({
      apiKey: SERVICE_KEY,
      models: [{ id: 'model-a' }],
      chat: () => ({ kind: 'text', content: JSON.stringify(data) }),
    });
    try {
      await choose('middle', await aServiceAt(stub.baseUrl), 'model-a');
      const model = await resolved('middle');
      const result = await structuredCall({
        model: model.model,
        structured: model.structured,
        system: 'Translate each line.',
        user: '1. αβγ жзи 字',
        schema: translationChunkOutput,
        timeoutMs: 3000,
      });
      expect(result).toMatchObject({ kind: 'ok', data });
      expect(stub.requests).toHaveLength(1);
      expect(stub.requests[0]?.authorization).toBe(`Bearer ${SERVICE_KEY}`);
      expect(stub.requests[0]?.body?.model).toBe('model-a');
    } finally {
      await stub.close();
    }
  });

  test('a resolved model gives a refusal that repeats the stored key without the key', async () => {
    const stub = await startServiceStub({
      apiKey: SERVICE_KEY,
      models: [{ id: 'model-a' }],
      chat: (request) => ({
        kind: 'error',
        status: 400,
        message: request.authorization ?? 'NO KEY HEADER',
      }),
    });
    try {
      await choose('middle', await aServiceAt(stub.baseUrl), 'model-a');
      const model = await resolved('middle');
      const result = await structuredCall({
        model: model.model,
        structured: model.structured,
        system: 'Translate each line.',
        user: '1. αβγ жзи 字',
        schema: translationChunkOutput,
        timeoutMs: PATIENT_CALL_LIMIT_MS,
      });
      expect(result).toMatchObject({
        kind: 'failed',
        classified: { detail: expect.stringContaining('[key]') },
      });
      expect(holdsPieceOf(result, SERVICE_KEY)).toBe(false);
    } finally {
      await stub.close();
    }
  });
});
