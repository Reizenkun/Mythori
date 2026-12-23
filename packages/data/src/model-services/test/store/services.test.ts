import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  modelChoices,
  modelServiceModels,
  modelServices,
  workspaces,
} from '../../../database/index.ts';
import type { EncryptedServiceKey } from '../../../keys/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import {
  addService,
  changeService,
  findService,
  listServices,
  removeService,
} from '../../store/services.ts';
import type { NewService, ServiceRow } from '../../types/model-services.ts';

// The character of a UUID's text that names its version.
const UUID_VERSION_INDEX = 14;
const FIRST_KEY: EncryptedServiceKey = { cipher: 'v1:first-cipher', hint: 'irst' };
const SECOND_KEY: EncryptedServiceKey = { cipher: 'v1:second-cipher', hint: 'cond' };
// How often the lock row looks for the change waiting on the locked row, and for how long.
const LOCK_POLL_MS = 10;
const LOCK_WAITER_LIMIT_MS = 5000;

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;

function aService(name: string): NewService {
  return {
    name,
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    key: FIRST_KEY,
    structuredMode: null,
  };
}

/** The service as a failed check left it: a change of address or key must clear all of this. */
async function failedCheck(service: ServiceRow): Promise<ServiceRow> {
  const [checked] = await db
    .update(modelServices)
    .set({ status: 'error', statusDetail: 'unreachable', checkedAt: new Date() })
    .where(eq(modelServices.id, service.id))
    .returning();
  if (checked === undefined) {
    throw new Error('the service to mark as checked is not there');
  }
  return checked;
}

async function insertModels(serviceId: string, modelIds: string[]): Promise<void> {
  const rows = modelIds.map((modelId) => ({
    serviceId,
    modelId,
    info: {},
    listVersion: 1,
    fetchedAt: new Date(),
  }));
  await db.insert(modelServiceModels).values(rows);
}

/** Waits until a request of this database waits on a lock: the change behind a locked row. */
async function waitForLockWaiter(): Promise<void> {
  const deadline = Date.now() + LOCK_WAITER_LIMIT_MS;
  while (Date.now() < deadline) {
    const result = await db.execute(
      sql`select count(*) as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    const waiting = Number(result.rows[0]?.waiting ?? 0);
    if (waiting > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error(`no request waited on a lock within ${LOCK_WAITER_LIMIT_MS} ms`);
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
  await db.delete(modelChoices);
  await db.delete(modelServices);
}, TEST_ROWS_TIMEOUT_MS);

describe('addService and findService', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('an added service is read back as it was given, unchecked', async () => {
    const added = await addService(db, workspaceId, aService('first'));
    expect(added).toEqual({
      id: expect.any(String),
      workspaceId,
      name: 'first',
      kind: 'openai-compatible',
      baseUrl: 'http://localhost:1234/v1',
      keyCipher: FIRST_KEY.cipher,
      keyHint: FIRST_KEY.hint,
      headers: {},
      structuredMode: null,
      enabled: true,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
      createdAt: expect.any(Date),
    });
    expect(added.id.charAt(UUID_VERSION_INDEX)).toBe('7');
    expect(await findService(db, workspaceId, added.id)).toEqual(added);
  });

  test('a service with no address and no key keeps both empty', async () => {
    const service = { ...aService('own'), kind: 'openai' as const, baseUrl: null, key: null };
    const added = await addService(db, workspaceId, service);
    expect(added).toMatchObject({ baseUrl: null, keyCipher: null, keyHint: null });
  });

  test('finds no service of another workspace, and none of an unknown id', async () => {
    const added = await addService(db, workspaceId, aService('first'));
    expect(await findService(db, otherWorkspaceId, added.id)).toBeNull();
    expect(await findService(db, workspaceId, randomUUIDv7())).toBeNull();
  });
});

describe('listServices', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test("lists the workspace's services in the order they were added, and no other's", async () => {
    await addService(db, workspaceId, aService('b'));
    await addService(db, otherWorkspaceId, aService('theirs'));
    await addService(db, workspaceId, aService('a'));
    await addService(db, workspaceId, aService('c'));
    const names = (await listServices(db, workspaceId)).map((service) => service.name);
    expect(names).toEqual(['b', 'a', 'c']);
  });

  test('lists nothing for a workspace with no services', async () => {
    await addService(db, workspaceId, aService('mine'));
    expect(await listServices(db, otherWorkspaceId)).toEqual([]);
  });
});

describe('changeService', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  const NEW_ADDRESS = 'https://models.example/v1';

  test('a rename keeps the status and the key', async () => {
    const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
    const outcome = await changeService(db, workspaceId, checked.id, { name: 'renamed' });
    expect(outcome).toEqual({ kind: 'changed', service: { ...checked, name: 'renamed' } });
  });

  test('a new structured mode keeps the status', async () => {
    const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
    const outcome = await changeService(db, workspaceId, checked.id, { structuredMode: 'prompt' });
    expect(outcome).toEqual({ kind: 'changed', service: { ...checked, structuredMode: 'prompt' } });
  });

  test('a new address with a key makes the service unchecked', async () => {
    const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
    const change = { baseUrl: NEW_ADDRESS, key: SECOND_KEY };
    const outcome = await changeService(db, workspaceId, checked.id, change);
    const service = {
      ...checked,
      baseUrl: NEW_ADDRESS,
      keyCipher: SECOND_KEY.cipher,
      keyHint: SECOND_KEY.hint,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
    };
    expect(outcome).toEqual({ kind: 'changed', service });
  });

  test('a new key makes the service unchecked, and keeps its address', async () => {
    const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
    const outcome = await changeService(db, workspaceId, checked.id, { key: SECOND_KEY });
    const service = {
      ...checked,
      keyCipher: SECOND_KEY.cipher,
      keyHint: SECOND_KEY.hint,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
    };
    expect(outcome).toEqual({ kind: 'changed', service });
  });

  test('a key set to null clears the cipher and the hint, and the status', async () => {
    const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
    const outcome = await changeService(db, workspaceId, checked.id, { key: null });
    const service = {
      ...checked,
      keyCipher: null,
      keyHint: null,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
    };
    expect(outcome).toEqual({ kind: 'changed', service });
  });

  // A stored key goes only to the address it was given for.
  test.each([
    ['another address', NEW_ADDRESS],
    ['no address', null],
  ])(
    'a service with a key is refused %s without a key, and nothing is written',
    async (_, baseUrl) => {
      const checked = await failedCheck(await addService(db, workspaceId, aService('first')));
      expect(await changeService(db, workspaceId, checked.id, { baseUrl })).toEqual({
        kind: 'key_needed',
      });
      expect(await findService(db, workspaceId, checked.id)).toEqual(checked);
    },
  );

  test.each([
    ['the same address again', FIRST_KEY, 'http://localhost:1234/v1', undefined],
    ['a new address with the key emptied', FIRST_KEY, NEW_ADDRESS, null],
    ['a new address on a service with no key', null, NEW_ADDRESS, undefined],
  ])('%s needs no key', async (_, key, baseUrl, changedKey) => {
    const added = await addService(db, workspaceId, { ...aService('first'), key });
    const change = changedKey === undefined ? { baseUrl } : { baseUrl, key: changedKey };
    const outcome = await changeService(db, workspaceId, added.id, change);
    expect(outcome).toMatchObject({ kind: 'changed', service: { baseUrl } });
  });

  test('a change of address waits for a key being set meanwhile, and is then refused', async () => {
    const keyless = await addService(db, workspaceId, { ...aService('first'), key: null });
    const isRowLocked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const keySetter = db.transaction(async (transaction) => {
      const ofService = eq(modelServices.id, keyless.id);
      await transaction.select().from(modelServices).where(ofService).for('update');
      const key = { keyCipher: FIRST_KEY.cipher, keyHint: FIRST_KEY.hint };
      await transaction.update(modelServices).set(key).where(ofService);
      isRowLocked.resolve();
      await release.promise;
    });
    await isRowLocked.promise;
    let isChangeSettled = false;
    const change = changeService(db, workspaceId, keyless.id, { baseUrl: NEW_ADDRESS }).finally(
      () => {
        isChangeSettled = true;
      },
    );
    await waitForLockWaiter();
    expect(isChangeSettled).toBe(false);
    release.resolve();
    await keySetter;
    expect(await change).toEqual({ kind: 'key_needed' });
    const row = await findService(db, workspaceId, keyless.id);
    expect(row).toMatchObject({ baseUrl: keyless.baseUrl, keyCipher: FIRST_KEY.cipher });
  });

  test("an unknown id and another workspace's service are not found, and nothing changes", async () => {
    const added = await addService(db, workspaceId, aService('first'));
    const change = { name: 'renamed', key: SECOND_KEY };
    const notFound = { kind: 'not_found' };
    expect(await changeService(db, workspaceId, randomUUIDv7(), change)).toEqual(notFound);
    expect(await changeService(db, otherWorkspaceId, added.id, change)).toEqual(notFound);
    expect(await findService(db, workspaceId, added.id)).toEqual(added);
  });
});

describe('removeService', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('removes a service no field has chosen, and its models with it', async () => {
    const added = await addService(db, workspaceId, aService('first'));
    await insertModels(added.id, ['model-a', 'model-b']);
    expect(await removeService(db, workspaceId, added.id)).toEqual({ kind: 'removed' });
    expect(await findService(db, workspaceId, added.id)).toBeNull();
    const models = eq(modelServiceModels.serviceId, added.id);
    expect(await db.$count(modelServiceModels, models)).toBe(0);
  });

  test('keeps a chosen service and names the fields that chose it', async () => {
    const added = await addService(db, workspaceId, aService('first'));
    await insertModels(added.id, ['model-a']);
    await db.insert(modelChoices).values([
      { workspaceId, field: 'strong', serviceId: added.id, modelId: 'model-a' },
      { workspaceId, field: 'junior', serviceId: added.id, modelId: 'model-a' },
    ]);
    expect(await removeService(db, workspaceId, added.id)).toEqual({
      kind: 'in_use',
      fields: ['junior', 'strong'],
    });
    expect(await findService(db, workspaceId, added.id)).toEqual(added);
    expect(await db.$count(modelServiceModels, eq(modelServiceModels.serviceId, added.id))).toBe(1);
  });

  test('gives not_found for an unknown id', async () => {
    expect(await removeService(db, workspaceId, randomUUIDv7())).toEqual({ kind: 'not_found' });
  });

  test("gives not_found for another workspace's service, and leaves it", async () => {
    const added = await addService(db, workspaceId, aService('first'));
    expect(await removeService(db, otherWorkspaceId, added.id)).toEqual({ kind: 'not_found' });
    expect(await findService(db, workspaceId, added.id)).toEqual(added);
  });
});
