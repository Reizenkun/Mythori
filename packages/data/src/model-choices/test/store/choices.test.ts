import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelChoiceInput, ModelChoiceParams } from '@mythori/shared/types/model-choices.ts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database, Transaction } from '../../../database/index.ts';
import { modelChoices, modelServices, workspaces } from '../../../database/index.ts';
import { removeService } from '../../../model-services/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { CHOICE_LOCK_WAIT_LIMIT_MS, listChoices, setChoice } from '../../store/choices.ts';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
// Longer than a choice's wait for a row, so that the wait's own limit ends it first.
const HELD_TEST_TIMEOUT_MS = 15_000;
// The longest a held row stays held: past a choice's limit on its wait, so that the limit ends
// the wait first, and short of a held test's timeout, so that a wait the choice does not end
// fails with its own reason instead of holding the row from the tests after it.
const ROW_HOLD_LIMIT_MS = 10_000;
// How often the wait for a waiting statement looks, and how long it looks before it gives up.
const LOCK_WAITER_POLL_MS = 5;
const LOCK_WAITER_LIMIT_MS = 5000;
const CLEARED: ModelChoiceInput = { serviceId: null, modelId: null, params: {} };

let database: TestDatabase | undefined;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;

async function aService(ofWorkspace: string = workspaceId): Promise<string> {
  const id = randomUUIDv7();
  await db
    .insert(modelServices)
    .values({ id, workspaceId: ofWorkspace, name: 'service', kind: 'openai' });
  return id;
}

function chosen(
  serviceId: string,
  modelId = 'vendor/model-1',
  params: ModelChoiceParams = {},
): ModelChoiceInput {
  return { serviceId, modelId, params };
}

/**
 * A transaction of another connection that runs `hold` and stays open until released, or for
 * ROW_HOLD_LIMIT_MS at most, its own waits limited as a choice's are. `locked` rejects when the
 * transaction fails. Release it in a finally.
 */
function holder(hold: (transaction: Transaction) => Promise<unknown>): {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
} {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const holdLimit = setTimeout(() => released.resolve(), ROW_HOLD_LIMIT_MS);
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${CHOICE_LOCK_WAIT_LIMIT_MS}`));
    await hold(transaction);
    locked.resolve();
    await released.promise;
  });
  // A failed hold ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  const release = (): void => {
    clearTimeout(holdLimit);
    released.resolve();
  };
  return { locked: locked.promise, release, done };
}

/** Resolves once a statement on the test's server waits for a lock; throws when none does in time. */
async function untilLockWait(): Promise<void> {
  const deadline = Date.now() + LOCK_WAITER_LIMIT_MS;
  while (Date.now() < deadline) {
    const result = await db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_locks where not granted`,
    );
    if ((result.rows[0]?.waiting ?? 0) > 0) {
      return;
    }
    await delay(LOCK_WAITER_POLL_MS);
  }
  throw new Error(`no statement came to wait for a lock within ${LOCK_WAITER_LIMIT_MS} ms`);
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

describe('listChoices and setChoice', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a workspace that has chosen nothing lists nothing', async () => {
    expect(await listChoices(db, workspaceId)).toEqual([]);
  });

  test('a choice is written whole and listed as written', async () => {
    const serviceId = await aService();
    const params = { temperature: 0.5, maxOutputTokens: 4000, reasoning: 'low' as const };
    const outcome = await setChoice(
      db,
      workspaceId,
      'middle',
      chosen(serviceId, 'model-a', params),
    );
    const row = { workspaceId, field: 'middle', serviceId, modelId: 'model-a', params };
    expect(outcome).toEqual({ kind: 'set', choice: row });
    expect(await listChoices(db, workspaceId)).toEqual([row]);
  });

  test('a second choice of the field replaces the first, its settings whole', async () => {
    const serviceId = await aService();
    const first = { temperature: 0.5, maxOutputTokens: 4000 };
    await setChoice(db, workspaceId, 'strong', chosen(serviceId, 'model-a', first));
    await setChoice(db, workspaceId, 'strong', chosen(serviceId, 'model-b', { callsAtOnce: 2 }));
    expect(await listChoices(db, workspaceId)).toEqual([
      { workspaceId, field: 'strong', serviceId, modelId: 'model-b', params: { callsAtOnce: 2 } },
    ]);
  });

  test('a cleared choice keeps its row, with neither a service nor a model', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'junior', chosen(serviceId));
    const outcome = await setChoice(db, workspaceId, 'junior', CLEARED);
    const row = { workspaceId, field: 'junior', serviceId: null, modelId: null, params: {} };
    expect(outcome).toEqual({ kind: 'set', choice: row });
    expect(await listChoices(db, workspaceId)).toEqual([row]);
  });

  test('a temperature of null reads back as null, and a setting left out is not stored', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'junior', chosen(serviceId, 'model-a', { temperature: null }));
    const [row] = await listChoices(db, workspaceId);
    expect(row?.params).toEqual({ temperature: null });
    expect(Object.keys(row?.params ?? {})).toEqual(['temperature']);
  });

  test('two fields may name one service', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'junior', chosen(serviceId, 'model-a'));
    await setChoice(db, workspaceId, 'strong', chosen(serviceId, 'model-b'));
    const listed = await listChoices(db, workspaceId);
    expect(listed.map((row) => [row.field, row.serviceId, row.modelId])).toEqual([
      ['junior', serviceId, 'model-a'],
      ['strong', serviceId, 'model-b'],
    ]);
  });

  test('a service the workspace does not have is not found, and nothing is written', async () => {
    const outcome = await setChoice(db, workspaceId, 'middle', chosen(randomUUIDv7()));
    expect(outcome).toEqual({ kind: 'service_not_found' });
    expect(await listChoices(db, workspaceId)).toEqual([]);
  });

  test("another workspace's service is not found, and nothing is written", async () => {
    const theirs = await aService(otherWorkspaceId);
    const outcome = await setChoice(db, workspaceId, 'middle', chosen(theirs));
    expect(outcome).toEqual({ kind: 'service_not_found' });
    expect(await listChoices(db, workspaceId)).toEqual([]);
    expect(await listChoices(db, otherWorkspaceId)).toEqual([]);
  });

  test("one workspace's list shows none of another's choices", async () => {
    const theirs = await aService(otherWorkspaceId);
    await setChoice(db, otherWorkspaceId, 'middle', chosen(theirs));
    expect(await listChoices(db, workspaceId)).toEqual([]);
    expect(await listChoices(db, otherWorkspaceId)).toHaveLength(1);
  });

  test('a chosen service is kept from removal with the field named, and removed once cleared', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'middle', chosen(serviceId));
    expect(await removeService(db, workspaceId, serviceId)).toEqual({
      kind: 'in_use',
      fields: ['middle'],
    });
    await setChoice(db, workspaceId, 'middle', CLEARED);
    expect(await removeService(db, workspaceId, serviceId)).toEqual({ kind: 'removed' });
  });
});

describe('a choice beside another transaction', () => {
  test('a choice made while its service is being removed finds no service, and writes nothing', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const serviceId = await aService();
    const removal = holder((transaction) =>
      transaction.delete(modelServices).where(eq(modelServices.id, serviceId)),
    );
    let choice: ReturnType<typeof setChoice> | undefined;
    try {
      await removal.locked;
      choice = setChoice(db, workspaceId, 'middle', chosen(serviceId));
      // The removal ends only once the choice waits on the service's row.
      await untilLockWait();
      removal.release();
      await removal.done;
      expect(await choice).toEqual({ kind: 'service_not_found' });
      expect(await listChoices(db, workspaceId)).toEqual([]);
    } finally {
      removal.release();
      await removal.done;
      // A failure above may leave the choice running: it ends once the removal does, and the
      // test's reason is the failure above, not the choice's own end.
      await choice?.catch(() => undefined);
    }
  });

  test('a choice that waits for a row another transaction holds gives up after its limit, and writes nothing', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const serviceId = await aService();
    const held = holder((transaction) =>
      transaction
        .select({ id: modelServices.id })
        .from(modelServices)
        .where(eq(modelServices.id, serviceId))
        .for('update'),
    );
    try {
      await held.locked;
      await expect(setChoice(db, workspaceId, 'middle', chosen(serviceId))).rejects.toHaveProperty(
        'cause.code',
        LOCK_NOT_AVAILABLE,
      );
      expect(await listChoices(db, workspaceId)).toEqual([]);
    } finally {
      held.release();
      await held.done;
    }
  });
});
