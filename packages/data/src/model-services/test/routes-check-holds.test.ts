import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ModelService } from '@mythori/shared/types/model-services.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { modelChoices, modelServices, roleHolds } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import { randomMasterKey } from '../../keys/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../test-database/index.ts';
import type { ServiceStub } from '../../test-service/index.ts';
import { startServiceStub } from '../../test-service/index.ts';
import { modelServicesRoutes } from '../routes.ts';
import { heldNow } from './services-database.ts';

// What the route of a connection check tells of the holds its check removed.

const SERVICES = '/api/model-services';
// Shaped like a service's key.
const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
const WRONG_KEY = 'sk-test-wrong-key-00000000000-bad1';
const STUB_MODELS = [{ id: 'model-a' }, { id: 'model-b' }];

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let stub: ServiceStub | undefined;
let app: AnyElysia;
/** What the routes told of the holds they removed. */
const told: { workspaceId: string; fields: readonly ModelField[] }[] = [];

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  stub = await startServiceStub({ apiKey: SERVICE_KEY, models: STUB_MODELS });
  const holdsLifted = (ofWorkspace: string, fields: readonly ModelField[]): void => {
    told.push({ workspaceId: ofWorkspace, fields });
  };
  const masterKey = randomMasterKey();
  const access = () => ({ db, workspaceId, masterKey, holdsLifted });
  app = new Elysia().use(invalidRequestAnswer()).use(modelServicesRoutes(access));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await stub?.close();
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(roleHolds);
  await db.delete(modelChoices);
  await db.delete(modelServices);
  told.splice(0);
}, TEST_ROWS_TIMEOUT_MS);

/** Posts to the routes; any answer but 200 is an error. */
async function posted(path: string, body?: unknown): Promise<ModelService> {
  const init: RequestInit = { method: 'POST' };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const answer = await app.handle(new Request(`http://localhost${path}`, init));
  const text = await answer.text();
  if (answer.status !== 200) {
    throw new Error(`POST ${path} answered ${answer.status}: ${text}`);
  }
  return JSON.parse(text) as ModelService;
}

/** A service at the stub that the junior model's field chose. */
async function chosenService(apiKey: string): Promise<ModelService> {
  const service = { name: 'stub', kind: 'openai-compatible', baseUrl: stub?.baseUrl, apiKey };
  const card = await posted(SERVICES, service);
  const choice = { serviceId: card.id, modelId: 'model-a' };
  await db.insert(modelChoices).values({ workspaceId, field: 'junior', ...choice });
  return card;
}

async function insertHold(): Promise<void> {
  await db.insert(roleHolds).values({ workspaceId, field: 'junior', reason: 'fatal_config' });
}

describe('a connection check', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('that passes tells the field whose hold it removed, once, and answers the card alone', async () => {
    const service = await chosenService(SERVICE_KEY);
    await insertHold();
    const checked = await posted(`${SERVICES}/${service.id}/check`);
    expect(checked).toMatchObject({ id: service.id, status: 'ok' });
    expect(Object.keys(checked).sort()).toEqual(Object.keys(service).sort());
    expect(told).toEqual([{ workspaceId, fields: ['junior'] }]);
    expect(await heldNow(db, workspaceId)).toEqual([]);
  });

  test('that fails tells nothing, and the hold stands', async () => {
    const service = await chosenService(WRONG_KEY);
    await insertHold();
    const checked = await posted(`${SERVICES}/${service.id}/check`);
    expect(checked).toMatchObject({ status: 'error', statusDetail: 'key_rejected' });
    expect(told).toEqual([]);
    expect(await heldNow(db, workspaceId)).toEqual(['junior']);
  });

  test('that passes tells nothing when no field waited', async () => {
    const service = await chosenService(SERVICE_KEY);
    expect(await posted(`${SERVICES}/${service.id}/check`)).toMatchObject({ status: 'ok' });
    expect(told).toEqual([]);
  });
});
