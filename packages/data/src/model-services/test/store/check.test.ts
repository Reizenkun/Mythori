import { randomUUIDv7 } from 'node:crypto';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database, Transaction } from '../../../database/index.ts';
import {
  modelChoices,
  modelServiceModels,
  modelServices,
  roleHolds,
  workspaces,
} from '../../../database/index.ts';
import type { HoldReason } from '../../../model-calls/index.ts';
import type { ModelInfo } from '../../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../../model-layer/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { listStoredModels, saveCheck } from '../../store/check.ts';
import { addService, changeService, findService, removeService } from '../../store/services.ts';
import type {
  ChangeOutcome,
  CheckOutcome,
  SaveCheckOutcome,
  ServiceRow,
} from '../../types/model-services.ts';
import { counts, HELD_TEST_TIMEOUT_MS, heldNow, holder } from '../services-database.ts';

// More than two chunks of an insert, the last one short.
const LONG_LIST_MODELS = 2_500;
const ID_DIGITS = 4;

const SERVICE_KEY = { cipher: 'v1:first-cipher', hint: 'irst' };
/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
/** How long a check may take to come to a held row: less than the row stays held. */
const LOCK_WAIT_SEEN_LIMIT_MS = 20_000;
const HOUR_MS = 3_600_000;
/** How often each choice of these tests was saved before its test. */
const SAVES = 3;

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;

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

/** The service as the route reads it before it asks the service. */
async function read(id: string): Promise<ServiceRow> {
  const service = await findService(db, workspaceId, id);
  if (service === null) {
    throw new Error('the service to check is not there');
  }
  return service;
}

/** The field's choice: a model of the service, or a cleared one. */
async function insertChoice(field: ModelField, serviceId: string | null): Promise<void> {
  const modelId = serviceId === null ? null : 'model-a';
  await db
    .insert(modelChoices)
    .values({ workspaceId, field, serviceId, modelId, generation: SAVES });
}

/** A hold of the field whose time to try again is an hour ahead, as a trial that is out leaves it. */
async function insertHold(
  field: ModelField,
  reason: HoldReason = 'transient',
  ofWorkspace: string = workspaceId,
): Promise<void> {
  const retryAt = new Date(Date.now() + HOUR_MS);
  await db.insert(roleHolds).values({ workspaceId: ofWorkspace, field, reason, retryAt });
}

/** Saves a good check with one model while `lock` keeps its one row: the save gives up on it. */
async function givesUpBehind(
  service: ServiceRow,
  lock: (transaction: Transaction) => Promise<unknown[]>,
): Promise<void> {
  const held = holder(db, async (transaction) => {
    // A lock of no row would hold nothing back.
    expect(await lock(transaction)).toHaveLength(1);
  });
  try {
    await held.locked;
    await expect(
      saveCheck(db, workspaceId, service, goodCheck([aModel('model-b')])),
    ).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
  } finally {
    held.release();
    await held.done;
  }
}

/** Resolves once a statement of this file's database waits on a lock: the check behind a held row. */
async function untilLockWait(): Promise<void> {
  await vi.waitFor(
    async () => {
      const waiting = await db.execute(
        sql`select pid from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
      );
      expect(waiting.rows).toHaveLength(1);
    },
    { timeout: LOCK_WAIT_SEEN_LIMIT_MS },
  );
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
  otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: database.userId });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(roleHolds);
  await db.delete(modelChoices);
  await db.delete(modelServices);
});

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

describe('what a check does to the holds of the fields that chose the service', () => {
  const FAILED: CheckOutcome = { status: 'error', failure: 'key_rejected' };
  const GOOD = goodCheck([aModel('model-a')]);

  test('one that passes removes them, those placed since it began too, and counts no save', {
    timeout: TEST_DATABASE_TIMEOUT_MS,
  }, async () => {
    const service = await read((await aService()).id);
    const other = await aService();
    // Against the order of their names.
    await insertChoice('strong', service.id);
    await insertChoice('junior', service.id);
    await insertChoice('middle', other.id);
    await insertChoice('uncensored', null);
    await insertHold('strong', 'fatal_config');
    await insertHold('junior');
    await insertHold('middle');
    await insertHold('uncensored', 'no_model');
    await insertHold('junior', 'transient', otherWorkspaceId);
    const outcome = await saveCheck(db, workspaceId, service, GOOD);
    expect(outcome).toMatchObject({ kind: 'saved', lifted: ['junior', 'strong'] });
    expect(await heldNow(db, workspaceId)).toEqual(['middle', 'uncensored']);
    expect(await heldNow(db, otherWorkspaceId)).toEqual(['junior']);
    expect(await counts(db, workspaceId)).toEqual({
      junior: SAVES,
      middle: SAVES,
      strong: SAVES,
      uncensored: SAVES,
    });
  });

  test.each<HoldReason>([
    'no_model',
    'key_unreadable',
    'fatal_config',
    'rate_limit',
    'transient',
    'timeout',
  ])(
    'one that passes removes a hold of the reason %s',
    {
      timeout: TEST_DATABASE_TIMEOUT_MS,
    },
    async (reason) => {
      const service = await aService();
      await insertChoice('strong', service.id);
      await insertHold('strong', reason);
      const outcome = await saveCheck(db, workspaceId, service, GOOD);
      expect(outcome).toMatchObject({ kind: 'saved', lifted: ['strong'] });
      expect(await heldNow(db, workspaceId)).toEqual([]);
    },
  );

  test('one that failed removes none', { timeout: TEST_DATABASE_TIMEOUT_MS }, async () => {
    const service = await aService();
    await insertChoice('strong', service.id);
    await insertHold('strong');
    const outcome = await saveCheck(db, workspaceId, service, FAILED);
    expect(outcome).toMatchObject({ kind: 'saved', lifted: [] });
    expect(await heldNow(db, workspaceId)).toEqual(['strong']);
  });

  test('one of a key changed meanwhile removes none', {
    timeout: TEST_DATABASE_TIMEOUT_MS,
  }, async () => {
    const service = await read((await aService()).id);
    changedService(await changeService(db, workspaceId, service.id, { key: null }));
    await insertChoice('strong', service.id);
    await insertHold('strong');
    expect(await saveCheck(db, workspaceId, service, GOOD)).toEqual({ kind: 'changed' });
    expect(await heldNow(db, workspaceId)).toEqual(['strong']);
  });

  test('one of a service no field chose removes none', {
    timeout: TEST_DATABASE_TIMEOUT_MS,
  }, async () => {
    const service = await aService();
    await insertHold('strong');
    const outcome = await saveCheck(db, workspaceId, service, GOOD);
    expect(outcome).toMatchObject({ kind: 'saved', lifted: [] });
    expect(await heldNow(db, workspaceId)).toEqual(['strong']);
  });

  test('one that cannot remove a hold gives up after its limit, and writes nothing', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const service = await aService();
    await saveCheck(db, workspaceId, service, GOOD);
    const failed = savedService(await saveCheck(db, workspaceId, service, FAILED));
    await insertChoice('strong', service.id);
    await insertHold('strong');
    await givesUpBehind(service, (transaction) =>
      transaction
        .select({ field: roleHolds.field })
        .from(roleHolds)
        .where(and(eq(roleHolds.workspaceId, workspaceId), eq(roleHolds.field, 'strong')))
        .for('update'),
    );
    expect(await read(service.id)).toEqual(failed);
    expect(await storedIds(service.id)).toEqual(['model-a']);
    expect(await heldNow(db, workspaceId)).toEqual(['strong']);
  });

  // A field cannot move to another service between the check's reading of the choices and its
  // removal of the holds: the save of a choice and the check wait for each other's lock.
  test('one that passes gives up on a save of a choice under way after its limit, and writes nothing', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const service = await aService();
    await insertChoice('junior', service.id);
    await insertHold('junior');
    await givesUpBehind(service, (transaction) =>
      transaction
        .select({ field: modelChoices.field })
        .from(modelChoices)
        .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.field, 'junior')))
        .for('no key update'),
    );
    expect(await read(service.id)).toEqual(service);
    expect(await storedIds(service.id)).toEqual([]);
    expect(await heldNow(db, workspaceId)).toEqual(['junior']);
  });

  test('one that passes waits for a save that moves a field to another service, and leaves its hold', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const service = await aService();
    const other = await aService();
    await insertChoice('junior', service.id);
    await insertChoice('strong', service.id);
    await insertHold('junior');
    await insertHold('strong');
    const moving = holder(db, async (transaction) => {
      const moved = await transaction
        .update(modelChoices)
        .set({ serviceId: other.id, generation: SAVES + 1 })
        .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.field, 'junior')))
        .returning({ field: modelChoices.field });
      expect(moved).toHaveLength(1);
    });
    let checking: Promise<SaveCheckOutcome>;
    let first: 'waits' | 'ended';
    try {
      await moving.locked;
      checking = saveCheck(db, workspaceId, service, GOOD);
      first = await Promise.race([
        untilLockWait().then(() => 'waits' as const),
        checking.then(() => 'ended' as const),
      ]);
    } finally {
      moving.release();
      await moving.done;
    }
    expect(await checking).toMatchObject({ kind: 'saved', lifted: ['strong'] });
    expect(await heldNow(db, workspaceId)).toEqual(['junior']);
    expect(first).toBe('waits');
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
