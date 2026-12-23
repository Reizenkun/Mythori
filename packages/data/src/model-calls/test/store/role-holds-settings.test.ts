import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { modelChoices, modelServices, roleHolds } from '../../../database/index.ts';
import { setChoice } from '../../../model-choices/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { placeHold, takeTrial } from '../../store/role-holds.ts';
import type { NewHold, Role, RoleHold } from '../../types/role-holds.ts';
import { allHolds, closeCallsDatabase, heldChoice, openCallsDatabase } from '../calls-database.ts';

// The hold of a call that read its field's settings before the user saved them anew.

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';

const SECOND_MS = 1_000;
const HOUR_MS = 3_600_000;
const TRIAL_MS = 60 * SECOND_MS;

/** A moment that many milliseconds after the tests' base, which is no whole second. */
function at(ms: number): Date {
  return new Date(Date.parse('2026-12-01T10:00:00.123Z') + ms);
}

const T = at(0);
/** When the calls of the tests fail. */
const FAILED_AT = at(5 * SECOND_MS);

let db: Database;
let role: Role;
let serviceId: string;

beforeAll(async () => {
  const opened = await openCallsDatabase();
  db = opened.db;
  const { workspaceId } = opened;
  role = { workspaceId, field: 'middle' };
  serviceId = randomUUIDv7();
  await db
    .insert(modelServices)
    .values({ id: serviceId, workspaceId, name: 'service', kind: 'openai' });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(roleHolds);
  await db.delete(modelChoices);
}, TEST_ROWS_TIMEOUT_MS);

/** Saves the field's choice, as the user does. */
async function save(modelId: string | null = 'model-a'): Promise<void> {
  const service = modelId === null ? null : serviceId;
  const input = { serviceId: service, modelId, params: {} };
  const outcome = await setChoice(db, role.workspaceId, role.field, input);
  expect(outcome).toMatchObject({ kind: 'set', choice: { modelId } });
}

/** What a call that failed at FAILED_AT writes for its job, by the count of saves it read. */
function failedCall(generation: number, trialAt?: Date): NewHold {
  const why = { reason: 'transient', detail: 'why it failed', jobId: 8 } as const;
  return { ...role, ...why, now: FAILED_AT, leastPauseMs: 10 * SECOND_MS, generation, trialAt };
}

/** A hold of the role that is due at T, its trial taken there. */
async function trialOfHold(reason: string): Promise<{ before: RoleHold; trialAt: Date }> {
  const times = { since: at(-10 * SECOND_MS), retryAt: T };
  const before = { ...role, reason, detail: null, ...times, failedJobIds: [7] };
  await db.insert(roleHolds).values(before);
  const trialAt = await takeTrial(db, { ...role, now: T, forMs: TRIAL_MS });
  if (trialAt === null) {
    throw new Error('the trial of a due hold was not given');
  }
  return { before, trialAt };
}

describe('a hold of a field', () => {
  test('is written by a call that read the count as it stands', async () => {
    const first = await placeHold(db, failedCall(0));
    expect(first).toMatchObject({ reason: 'transient' });
    expect(await allHolds(db)).toEqual([first]);
    await save('model-a');
    await save('model-b');
    expect(await allHolds(db)).toEqual([]);
    const second = await placeHold(db, failedCall(2));
    expect(second).toMatchObject({ reason: 'transient' });
    expect(await allHolds(db)).toEqual([second]);
  });

  test('saved since the call read it is not written', async () => {
    await save();
    expect(await placeHold(db, failedCall(0))).toBe('saved_since');
    expect(await allHolds(db)).toEqual([]);
  });
});

describe('the trial of a call whose field was saved meanwhile', () => {
  test('is given back when its hold stayed: a field with no model has none still', async () => {
    const { before, trialAt } = await trialOfHold('no_model');
    await save(null);
    expect(await placeHold(db, failedCall(0, trialAt))).toBe('saved_since');
    expect(await allHolds(db)).toEqual([{ ...before, retryAt: FAILED_AT }]);
  });

  test('brings no hold back when the save removed it', async () => {
    const { trialAt } = await trialOfHold('transient');
    await save();
    expect(await placeHold(db, failedCall(0, trialAt))).toBe('saved_since');
    expect(await allHolds(db)).toEqual([]);
  });

  test.each([
    { name: 'no trial', trialAt: undefined },
    { name: 'a trial of another time', trialAt: at(TRIAL_MS) },
  ])('leaves a newer hold as it is, the call with $name', async ({ trialAt }) => {
    await save();
    const why = { reason: 'fatal_config', detail: 'a detail' };
    const newer = { ...role, ...why, since: T, failedJobIds: [7] };
    await db.insert(roleHolds).values({ ...newer, retryAt: at(HOUR_MS) });
    expect(await placeHold(db, failedCall(0, trialAt))).toBe('saved_since');
    expect(await allHolds(db)).toEqual([{ ...newer, retryAt: at(HOUR_MS) }]);
  });
});

test('a hold waits for a save of its field under way, and gives up after its limit', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  await save();
  const saving = heldChoice(db, role);
  try {
    await saving.locked;
    await expect(placeHold(db, failedCall(1))).rejects.toHaveProperty(
      'cause.code',
      LOCK_NOT_AVAILABLE,
    );
  } finally {
    saving.release();
    await saving.done;
  }
  expect(await allHolds(db)).toEqual([]);
});
