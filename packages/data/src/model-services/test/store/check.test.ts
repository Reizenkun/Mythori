import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { modelServiceModels, modelServices } from '../../../database/index.ts';
import type { ModelInfo } from '../../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../../model-layer/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { listStoredModels, saveCheck } from '../../store/check.ts';
import { addService, changeService, findService, removeService } from '../../store/services.ts';
import type {
  ChangeOutcome,
  CheckOutcome,
  SaveCheckOutcome,
  ServiceRow,
} from '../../types/model-services.ts';

// More than two chunks of an insert, the last one short.
const LONG_LIST_MODELS = 2_500;
const ID_DIGITS = 4;

const SERVICE_KEY = { cipher: 'v1:first-cipher', hint: 'irst' };

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;

function aModel(id: string, name: string | null = `Model ${id}`): ModelInfo {
  return {
    id,
    name,
    contextLength: 128_000,
    maxOutputTokens: null,
    pricing: { input: 1.5, output: 6, cacheRead: null },
    subscription: null,
    serviceTiers: ['flex'],
    vision: true,
    reasoningEfforts: [],
  };
}

function goodCheck(models: ModelInfo[]): CheckOutcome {
  return { status: 'ok', models };
}

async function aService(): Promise<ServiceRow> {
  return addService(db, workspaceId, {
    name: 'local',
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    key: SERVICE_KEY,
    structuredMode: null,
  });
}

function changedService(outcome: ChangeOutcome): ServiceRow {
  if (outcome.kind !== 'changed') {
    throw new Error(`the service was not changed: ${outcome.kind}`);
  }
  return outcome.service;
}

function savedService(outcome: SaveCheckOutcome): ServiceRow {
  if (outcome.kind !== 'saved') {
    throw new Error(`the check was not saved: ${outcome.kind}`);
  }
  return outcome.service;
}

async function modelRowsOf(serviceId: string) {
  return db.select().from(modelServiceModels).where(eq(modelServiceModels.serviceId, serviceId));
}

async function storedIds(serviceId: string): Promise<string[] | undefined> {
  const models = await listStoredModels(db, workspaceId, serviceId);
  return models?.map((model) => model.id);
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(modelServices);
}, TEST_ROWS_TIMEOUT_MS);

describe('saveCheck', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a good check stores the list and marks the service ok', async () => {
    const service = await aService();
    const models = [aModel('model-a'), aModel('model-b', null)];
    const saved = savedService(await saveCheck(db, workspaceId, service, goodCheck(models)));
    expect(saved).toEqual({
      ...service,
      status: 'ok',
      statusDetail: null,
      checkedAt: expect.any(Date),
    });
    expect(await listStoredModels(db, workspaceId, service.id)).toEqual(models);
  });

  test('a good check replaces the list: an id it no longer has is gone', async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a'), aModel('model-b')]));
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-b'), aModel('model-c')]));
    expect(await storedIds(service.id)).toEqual(['model-b', 'model-c']);
  });

  test("a model is fetched at the check's time, with the list's version and no id in its info", async () => {
    const service = await aService();
    const saved = savedService(
      await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')])),
    );
    const [row] = await modelRowsOf(service.id);
    expect(row?.fetchedAt).toEqual(saved.checkedAt);
    expect(row?.listVersion).toBe(MODEL_LIST_VERSION);
    expect(row?.info).not.toHaveProperty('id');
  });

  test('a failed check keeps the list and writes why it failed', async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')]));
    const failed: CheckOutcome = { status: 'error', failure: 'key_rejected' };
    const saved = savedService(await saveCheck(db, workspaceId, service, failed));
    expect(saved).toMatchObject({ status: 'error', statusDetail: 'key_rejected' });
    expect(saved.checkedAt).toBeInstanceOf(Date);
    expect(await storedIds(service.id)).toEqual(['model-a']);
  });

  test('an address changed since the check read the service gives changed, and writes nothing', async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')]));
    const baseUrl = 'https://models.example/v1';
    // The same key again: a new address takes one, and only the address differs.
    const change = { baseUrl, key: SERVICE_KEY };
    const changed = changedService(await changeService(db, workspaceId, service.id, change));
    const outcome = await saveCheck(db, workspaceId, service, goodCheck([aModel('model-b')]));
    expect(outcome).toEqual({ kind: 'changed' });
    expect(await findService(db, workspaceId, service.id)).toEqual(changed);
    expect(await storedIds(service.id)).toEqual(['model-a']);
  });

  test('a key changed since the check read the service gives changed, and writes nothing', async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')]));
    const key = { cipher: 'v1:second-cipher', hint: 'cond' };
    const changed = changedService(await changeService(db, workspaceId, service.id, { key }));
    const failed: CheckOutcome = { status: 'error', failure: 'unreachable' };
    expect(await saveCheck(db, workspaceId, service, failed)).toEqual({ kind: 'changed' });
    expect(await findService(db, workspaceId, service.id)).toEqual(changed);
    expect(await storedIds(service.id)).toEqual(['model-a']);
  });

  test('a service removed since the check read it gives not_found, and stores no models', async () => {
    const service = await aService();
    await removeService(db, workspaceId, service.id);
    const outcome = await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')]));
    expect(outcome).toEqual({ kind: 'not_found' });
    expect(await modelRowsOf(service.id)).toEqual([]);
  });

  test('two models of one id make one row, the later one', async () => {
    const service = await aService();
    const later = aModel('model-a', 'later');
    const models = [aModel('model-a', 'earlier'), aModel('model-b'), later];
    await saveCheck(db, workspaceId, service, goodCheck(models));
    expect(await listStoredModels(db, workspaceId, service.id)).toEqual([later, aModel('model-b')]);
  });

  test(`stores a list of ${LONG_LIST_MODELS} models`, async () => {
    const service = await aService();
    const models = Array.from({ length: LONG_LIST_MODELS }, (_, i) =>
      aModel(`model-${String(i).padStart(ID_DIGITS, '0')}`),
    );
    await saveCheck(db, workspaceId, service, goodCheck(models));
    expect(await db.$count(modelServiceModels)).toBe(LONG_LIST_MODELS);
    expect(await listStoredModels(db, workspaceId, service.id)).toEqual(models);
  });

  test('an empty list is a good check, and leaves no models', async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, goodCheck([aModel('model-a')]));
    const saved = savedService(await saveCheck(db, workspaceId, service, goodCheck([])));
    expect(saved.status).toBe('ok');
    expect(await modelRowsOf(service.id)).toEqual([]);
  });
});

describe('listStoredModels', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('gives the stored models ordered by id', async () => {
    const service = await aService();
    const models = [aModel('model-c'), aModel('model-a'), aModel('model-b')];
    await saveCheck(db, workspaceId, service, goodCheck(models));
    expect(await storedIds(service.id)).toEqual(['model-a', 'model-b', 'model-c']);
  });

  test('gives an empty list for a service never checked', async () => {
    const service = await aService();
    expect(await listStoredModels(db, workspaceId, service.id)).toEqual([]);
  });

  test('gives null for an unknown service', async () => {
    expect(await listStoredModels(db, workspaceId, randomUUIDv7())).toBeNull();
  });
});
