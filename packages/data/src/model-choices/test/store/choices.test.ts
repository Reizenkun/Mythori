import { randomUUIDv7 } from 'node:crypto';
import type {
  ModelChoiceInput,
  ModelChoiceParams,
  ModelField,
} from '@mythori/shared/types/model-choices.ts';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { modelChoices, modelServices, roleHolds, workspaces } from '../../../database/index.ts';
import { removeService } from '../../../model-services/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { listChoices, setChoice } from '../../store/choices.ts';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
const CLEARED: ModelChoiceInput = { serviceId: null, modelId: null, params: {} };
const HOUR_MS = 3_600_000;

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

/** A hold of the field whose time to try again is an hour ahead. */
async function aHold(
  field: ModelField,
  reason: string,
  ofWorkspace: string = workspaceId,
): Promise<void> {
  const retryAt = new Date(Date.now() + HOUR_MS);
  await db.insert(roleHolds).values({ workspaceId: ofWorkspace, field, reason, retryAt });
}

/** The holds of every workspace, by field. */
function storedHolds() {
  return db.select().from(roleHolds).orderBy(asc(roleHolds.field));
}

/** How often each field of the workspace was saved. */
async function counts(): Promise<Record<string, number>> {
  const rows = await listChoices(db, workspaceId);
  return Object.fromEntries(rows.map((row) => [row.field, row.generation]));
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
    const row = {
      workspaceId,
      field: 'middle',
      serviceId,
      modelId: 'model-a',
      params,
      generation: 1,
    };
    expect(outcome).toEqual({ kind: 'set', choice: row, isHoldLifted: false });
    expect(await listChoices(db, workspaceId)).toEqual([row]);
  });

  test('a second choice of the field replaces the first, its settings whole', async () => {
    const serviceId = await aService();
    const first = { temperature: 0.5, maxOutputTokens: 4000 };
    await setChoice(db, workspaceId, 'strong', chosen(serviceId, 'model-a', first));
    await setChoice(db, workspaceId, 'strong', chosen(serviceId, 'model-b', { callsAtOnce: 2 }));
    expect(await listChoices(db, workspaceId)).toEqual([
      {
        workspaceId,
        field: 'strong',
        serviceId,
        modelId: 'model-b',
        params: { callsAtOnce: 2 },
        generation: 2,
      },
    ]);
  });

  test('a cleared choice keeps its row, with neither a service nor a model', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'junior', chosen(serviceId));
    const outcome = await setChoice(db, workspaceId, 'junior', CLEARED);
    const row = {
      workspaceId,
      field: 'junior',
      serviceId: null,
      modelId: null,
      params: {},
      generation: 2,
    };
    expect(outcome).toEqual({ kind: 'set', choice: row, isHoldLifted: false });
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

describe('what a save does to the hold of its field', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('a first save leaves the count at 1, a second at 2', async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'middle', chosen(serviceId, 'model-a'));
    expect(await counts()).toEqual({ middle: 1 });
    await setChoice(db, workspaceId, 'middle', chosen(serviceId, 'model-b'));
    expect(await counts()).toEqual({ middle: 2 });
  });

  test.each(['no_model', 'key_unreadable', 'fatal_config', 'rate_limit', 'transient', 'timeout'])(
    'a save with a model removes the hold of %s, though its time is ahead',
    async (reason) => {
      const serviceId = await aService();
      await aHold('middle', reason);
      const outcome = await setChoice(db, workspaceId, 'middle', chosen(serviceId));
      expect(outcome).toMatchObject({ kind: 'set', isHoldLifted: true });
      expect(await storedHolds()).toEqual([]);
    },
  );

  test("a save leaves another field's hold and another workspace's, and says that it removed none", async () => {
    const serviceId = await aService();
    await aHold('strong', 'transient');
    await aHold('middle', 'transient', otherWorkspaceId);
    const before = await storedHolds();
    const outcome = await setChoice(db, workspaceId, 'middle', chosen(serviceId));
    expect(outcome).toMatchObject({ kind: 'set', isHoldLifted: false });
    expect(before).toHaveLength(2);
    expect(await storedHolds()).toEqual(before);
  });

  test('a save with no model keeps the hold of a field with no model, and removes another', async () => {
    await aHold('middle', 'no_model');
    const before = await storedHolds();
    const kept = await setChoice(db, workspaceId, 'middle', CLEARED);
    expect(kept).toMatchObject({ kind: 'set', isHoldLifted: false });
    expect(await storedHolds()).toEqual(before);
    expect(await counts()).toEqual({ middle: 1 });

    await db.delete(roleHolds);
    await aHold('middle', 'fatal_config');
    const lifted = await setChoice(db, workspaceId, 'middle', CLEARED);
    expect(lifted).toMatchObject({ kind: 'set', isHoldLifted: true });
    expect(await storedHolds()).toEqual([]);
    expect(await counts()).toEqual({ middle: 2 });
  });
});

describe('a choice beside another transaction', () => {
  test('a choice made while its service is being removed finds no service, and writes nothing', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const serviceId = await aService();
    const removal = heldLock(db, (transaction) =>
      transaction.delete(modelServices).where(eq(modelServices.id, serviceId)),
    );
    let choice: ReturnType<typeof setChoice> | undefined;
    try {
      await removal.locked;
      choice = setChoice(db, workspaceId, 'middle', chosen(serviceId));
      // The removal ends only once the choice waits on the service's row.
      await untilWaiting(removal, choice);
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
    const held = heldLock(db, (transaction) =>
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

  test("a save that cannot remove the field's hold gives up after its limit, and writes no choice", {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const serviceId = await aService();
    await setChoice(db, workspaceId, 'middle', chosen(serviceId, 'model-a'));
    await aHold('middle', 'fatal_config');
    const choicesBefore = await listChoices(db, workspaceId);
    const holdsBefore = await storedHolds();
    const held = heldLock(db, (transaction) =>
      transaction
        .select({ field: roleHolds.field })
        .from(roleHolds)
        .where(and(eq(roleHolds.workspaceId, workspaceId), eq(roleHolds.field, 'middle')))
        .for('update'),
    );
    try {
      await held.locked;
      await expect(
        setChoice(db, workspaceId, 'middle', chosen(serviceId, 'model-b')),
      ).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    } finally {
      held.release();
      await held.done;
    }
    expect(choicesBefore).toMatchObject([{ modelId: 'model-a', generation: 1 }]);
    expect(await listChoices(db, workspaceId)).toEqual(choicesBefore);
    expect(await storedHolds()).toEqual(holdsBefore);
  });
});
