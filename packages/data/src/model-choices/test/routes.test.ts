import { randomUUIDv7 } from 'node:crypto';
import {
  MODEL_ID_MAX_CHARACTERS,
  MODEL_NEEDED_MESSAGE,
  modelField,
  SERVICE_NEEDED_MESSAGE,
  SERVICE_NOT_FOUND_MESSAGE,
} from '@mythori/shared/schemas/model-choices.ts';
import type { ModelChoice, ModelField } from '@mythori/shared/types/model-choices.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { modelChoices, modelServices, roleHolds } from '../../database/index.ts';
import type { InvalidRequestBody } from '../../invalid-request/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import { encryptServiceKey, randomMasterKey } from '../../keys/index.ts';
import { modelServicesRoutes } from '../../model-services/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../test-database/index.ts';
import { modelChoicesRoutes } from '../routes.ts';

// Shaped like a service's key, so an answer that sends one back shows.
const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
const CHOICES = '/api/model-choices';
const SERVICES = '/api/model-services';
// A service id no workspace has: a body that names it is refused by its schema before any lookup.
const SOME_SERVICE_ID = '0190a0f0-0000-7000-8000-000000000009';
const EMPTY = { serviceId: null, modelId: null, params: {} };

interface Answer {
  status: number;
  text: string;
}

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let app: AnyElysia;
const masterKey = randomMasterKey();
const answerTexts: string[] = [];
const ciphers: string[] = [];
/** What the routes told of the holds their saves removed. */
const lifted: { workspaceId: string; fields: readonly ModelField[] }[] = [];

function holdsLifted(ofWorkspace: string, fields: readonly ModelField[]): void {
  lifted.push({ workspaceId: ofWorkspace, fields });
}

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

/** A service of the workspace with a key, stored as the services' part stores it. */
async function aService(): Promise<string> {
  const id = randomUUIDv7();
  const key = encryptServiceKey(masterKey, SERVICE_KEY);
  ciphers.push(key.cipher);
  await db.insert(modelServices).values({
    id,
    workspaceId,
    name: 'service',
    kind: 'openai',
    keyCipher: key.cipher,
    keyHint: key.hint,
  });
  return id;
}

async function listed(): Promise<ModelChoice[]> {
  const answer = await send('GET', CHOICES);
  expect(answer.status).toBe(200);
  return bodyOf<ModelChoice[]>(answer);
}

/** The paths a refusal names, each once. */
function refusedAt(answer: Answer, on: string): string[] {
  expect(answer.status).toBe(422);
  const { error } = bodyOf<InvalidRequestBody>(answer);
  expect(error).toMatchObject({ code: 'request.invalid', on });
  return [...new Set(error.issues.map((issue) => issue.path))];
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  const access = () => ({ db, workspaceId, holdsLifted });
  const servicesAccess = () => ({ db, workspaceId, masterKey, holdsLifted });
  app = new Elysia()
    .use(invalidRequestAnswer())
    .use(modelChoicesRoutes(access))
    .use(modelServicesRoutes(servicesAccess));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  lifted.splice(0);
  await db.delete(roleHolds);
  await db.delete(modelChoices);
  await db.delete(modelServices);
}, TEST_ROWS_TIMEOUT_MS);

describe('the five fields', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a workspace that has chosen nothing shows the five fields empty, in their order', async () => {
    expect(await listed()).toEqual(modelField.options.map((field) => ({ field, ...EMPTY })));
  });

  test('each of the five fields takes its own model, and shows it', async () => {
    const serviceId = await aService();
    for (const field of modelField.options) {
      const choice = { serviceId, modelId: `model-${field}`, params: { callsAtOnce: 2 } };
      const answer = await send('PUT', `${CHOICES}/${field}`, choice);
      expect(answer.status).toBe(200);
      expect(bodyOf(answer)).toEqual({ field, ...choice });
    }
    expect(await listed()).toEqual(
      modelField.options.map((field) => ({
        field,
        serviceId,
        modelId: `model-${field}`,
        params: { callsAtOnce: 2 },
      })),
    );
  });

  // One model a field: a fallback sent beside it is neither kept nor shown.
  test('a fallback or another model sent beside the choice is dropped, never stored or shown', async () => {
    const serviceId = await aService();
    const answer = await send('PUT', `${CHOICES}/strong`, {
      serviceId,
      modelId: 'vendor/model-1',
      params: { temperature: 0.5, fallback: 'vendor/model-2' },
      fallback: { serviceId, modelId: 'vendor/model-2' },
      alt: 'vendor/model-3',
    });
    expect(answer.status).toBe(200);
    const shown = {
      field: 'strong',
      serviceId,
      modelId: 'vendor/model-1',
      params: { temperature: 0.5 },
    };
    expect(bodyOf(answer)).toEqual(shown);
    const list = await send('GET', CHOICES);
    const rows = await db.select().from(modelChoices);
    expect(rows).toEqual([{ workspaceId, ...shown, generation: 1 }]);
    for (const text of [answer.text, list.text, JSON.stringify(rows)]) {
      expect(text).not.toContain('"fallback"');
      expect(text).not.toContain('"alt"');
      expect(text).not.toContain('vendor/model-2');
      expect(text).not.toContain('vendor/model-3');
    }
  });

  test('a field outside the five is refused at the field', async () => {
    const serviceId = await aService();
    const answer = await send('PUT', `${CHOICES}/fallback`, {
      serviceId,
      modelId: 'm',
      params: {},
    });
    expect(refusedAt(answer, 'params')).toEqual(['field']);
    expect(await db.select().from(modelChoices)).toEqual([]);
  });

  const choice = { serviceId: SOME_SERVICE_ID, modelId: 'vendor/model-1', params: {} };
  test.each([
    [
      'a temperature below zero',
      { ...choice, params: { temperature: -0.1 } },
      'params.temperature',
    ],
    ['a temperature above two', { ...choice, params: { temperature: 2.1 } }, 'params.temperature'],
    [
      'no room for an answer',
      { ...choice, params: { maxOutputTokens: 0 } },
      'params.maxOutputTokens',
    ],
    [
      'an output limit that is not whole',
      { ...choice, params: { maxOutputTokens: 1.5 } },
      'params.maxOutputTokens',
    ],
    [
      'an output limit above the greatest',
      { ...choice, params: { maxOutputTokens: 200_001 } },
      'params.maxOutputTokens',
    ],
    ['no call at once', { ...choice, params: { callsAtOnce: 0 } }, 'params.callsAtOnce'],
    [
      'more calls at once than the most',
      { ...choice, params: { callsAtOnce: 17 } },
      'params.callsAtOnce',
    ],
    [
      'a reasoning effort outside the list',
      { ...choice, params: { reasoning: 'max' } },
      'params.reasoning',
    ],
    [
      'the default tier by name',
      { ...choice, params: { serviceTier: 'default' } },
      'params.serviceTier',
    ],
    ['no settings object', { serviceId: SOME_SERVICE_ID, modelId: 'vendor/model-1' }, 'params'],
    ['a service id that is not a uuid', { ...choice, serviceId: 'service-1' }, 'serviceId'],
    ['a service without its model', { ...choice, modelId: null }, 'modelId'],
    ['a model without its service', { ...choice, serviceId: null }, 'serviceId'],
    ['an empty model id', { ...choice, modelId: '' }, 'modelId'],
    [
      'a model id longer than the greatest',
      { ...choice, modelId: 'm'.repeat(MODEL_ID_MAX_CHARACTERS + 1) },
      'modelId',
    ],
    ['a model id with a null character', { ...choice, modelId: 'vendor/\u0000model' }, 'modelId'],
    [
      'a model id with a lone half of a surrogate pair',
      { ...choice, modelId: 'vendor/model-\uD83D' },
      'modelId',
    ],
  ])('a choice with %s is refused at its place, and nothing is written', async (_, body, path) => {
    const answer = await send('PUT', `${CHOICES}/middle`, body);
    expect(refusedAt(answer, 'body')).toEqual([path]);
    expect(await db.select().from(modelChoices)).toEqual([]);
  });

  test('the two refusals of half a choice say what is missing', async () => {
    const withoutModel = await send('PUT', `${CHOICES}/middle`, { ...choice, modelId: null });
    expect(bodyOf<InvalidRequestBody>(withoutModel).error.issues).toEqual([
      { path: 'modelId', message: MODEL_NEEDED_MESSAGE },
    ]);
    const withoutService = await send('PUT', `${CHOICES}/middle`, { ...choice, serviceId: null });
    expect(bodyOf<InvalidRequestBody>(withoutService).error.issues).toEqual([
      { path: 'serviceId', message: SERVICE_NEEDED_MESSAGE },
    ]);
  });

  test('a service the workspace does not have is refused at the service, and nothing is written', async () => {
    const answer = await send('PUT', `${CHOICES}/middle`, { ...choice, serviceId: randomUUIDv7() });
    expect(answer.status).toBe(422);
    expect(bodyOf(answer)).toEqual({
      error: {
        code: 'request.invalid',
        on: 'body',
        issues: [{ path: 'serviceId', message: SERVICE_NOT_FOUND_MESSAGE }],
      },
    });
    expect(await db.select().from(modelChoices)).toEqual([]);
  });

  test('a cleared choice answers with the field empty', async () => {
    const serviceId = await aService();
    expect((await send('PUT', `${CHOICES}/junior`, { ...choice, serviceId })).status).toBe(200);
    const answer = await send('PUT', `${CHOICES}/junior`, EMPTY);
    expect(answer.status).toBe(200);
    expect(bodyOf(answer)).toEqual({ field: 'junior', ...EMPTY });
    expect((await listed())[0]).toEqual({ field: 'junior', ...EMPTY });
  });

  test('a chosen service is kept from removal with its field named, and removed once cleared', async () => {
    const serviceId = await aService();
    expect((await send('PUT', `${CHOICES}/strong`, { ...choice, serviceId })).status).toBe(200);
    const refused = await send('DELETE', `${SERVICES}/${serviceId}`);
    expect(refused.status).toBe(409);
    expect(bodyOf(refused)).toEqual({ error: { code: 'service.in_use', fields: ['strong'] } });
    expect((await send('PUT', `${CHOICES}/strong`, EMPTY)).status).toBe(200);
    expect((await send('DELETE', `${SERVICES}/${serviceId}`)).status).toBe(200);
    expect(await db.select().from(modelServices).where(eq(modelServices.id, serviceId))).toEqual(
      [],
    );
  });
});

describe('the hold of the saved field', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  const choice = { modelId: 'vendor/model-1', params: {} };

  async function aHold(field: ModelField): Promise<void> {
    await db.insert(roleHolds).values({ workspaceId, field, reason: 'fatal_config' });
  }

  test('is told once when the save removed it, and the answer is the choice alone', async () => {
    const serviceId = await aService();
    await aHold('middle');
    const answer = await send('PUT', `${CHOICES}/middle`, { ...choice, serviceId });
    expect(answer.status).toBe(200);
    expect(lifted).toEqual([{ workspaceId, fields: ['middle'] }]);
    expect(bodyOf(answer)).toEqual({ field: 'middle', ...choice, serviceId });
  });

  test('is not told by a save with none to remove, nor by a refused one', async () => {
    const serviceId = await aService();
    await aHold('strong');
    const saved = await send('PUT', `${CHOICES}/middle`, { ...choice, serviceId });
    expect(saved.status).toBe(200);
    const refused = [
      await send('PUT', `${CHOICES}/strong`, { ...choice, serviceId: randomUUIDv7() }),
      await send('PUT', `${CHOICES}/strong`, { ...choice, serviceId: null }),
    ];
    expect(refused.map((answer) => answer.status)).toEqual([422, 422]);
    expect(lifted).toEqual([]);
  });
});

describe('every answer of this file', () => {
  // The last test: it reads the answers all the tests above got.
  test('held no service key, no cipher of one and no field of the stored key', () => {
    expect(answerTexts.length).toBeGreaterThan(0);
    expect(ciphers.length).toBeGreaterThan(0);
    for (const text of answerTexts) {
      expect(text).not.toContain(SERVICE_KEY);
      expect(text).not.toContain('keyCipher');
      expect(text).not.toContain('keyHint');
      for (const cipher of ciphers) {
        expect(text).not.toContain(cipher);
      }
    }
  });
});
