import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobAttempts, jobs, modelCalls } from '../../../database/index.ts';
import type { Claimed } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { CALL_LOG_LOCK_WAIT_LIMIT_MS, insertCall } from '../../store/call-log.ts';
import type { CallRecord } from '../../types/model-calls.ts';
import { closeCallsDatabase, openCallsDatabase } from '../calls-database.ts';

/** PostgreSQL's code for a row whose key another row already holds. */
const UNIQUE_VIOLATION = '23505';
/** PostgreSQL's code for a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';

/** How long the holder of the attempt's row waits to have it; the database ends that wait. */
const LOCK_TAKEN_LIMIT_MS = 20_000;
// The longest the attempt's row stays held: past the log's own limit on a wait for it, so that
// the limit ends the wait first, also on a loaded machine.
const ROW_HOLD_LIMIT_MS = 30_000;
// Past the wait for the row and the hold of it, so that a wait the log does not end fails with
// its own reason.
const HELD_TEST_TIMEOUT_MS = LOCK_TAKEN_LIMIT_MS + ROW_HOLD_LIMIT_MS + 20_000;

/** How long a second holder waits for the first. */
const LATE_LOCK_MS = 8_000;
// Counted from the hold's start it is past the log's five seconds; counted from the call that
// started the holder, four seconds of it would be left.
const SHORT_HOLD_MS = 12_000;

let db: Database;
let claimNew: () => Promise<Claimed>;
let claimed: Claimed;

beforeAll(async () => {
  ({ db, claimNew } = await openCallsDatabase());
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  claimed = await claimNew();
});

/** A call of the test's attempt with a value of its own in every column. */
function aRecord(fields: Partial<CallRecord> = {}): CallRecord {
  return {
    attemptId: claimed.attemptId,
    seq: 1,
    field: 'strong',
    serviceId: randomUUIDv7(),
    modelId: 'vendor/model-a',
    outcome: 'ok',
    repaired: true,
    inputTokens: 1000,
    cachedInputTokens: 400,
    outputTokens: 200,
    ms: 1500,
    costUsd: 0.0049,
    response: '{"lines": [',
    errorDetail: 'a detail',
    ...fields,
  };
}

/** The attempt's rows in the order of their numbers, without what the database fills itself. */
async function rowsOfAttempt() {
  const rows = await db
    .select()
    .from(modelCalls)
    .where(eq(modelCalls.attemptId, claimed.attemptId))
    .orderBy(asc(modelCalls.seq));
  return rows.map(({ id: _id, createdAt: _createdAt, ...record }) => record);
}

/**
 * The attempt's row locked for update by a transaction of another connection, until released and
 * for the hold limit at most, counted from the moment the row is held. Release it in a finally.
 */
function heldAttempt(holdLimitMs = ROW_HOLD_LIMIT_MS): {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
} {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_TAKEN_LIMIT_MS}`));
    await transaction
      .select({ attemptId: jobAttempts.attemptId })
      .from(jobAttempts)
      .where(eq(jobAttempts.attemptId, claimed.attemptId))
      .for('update');
    // Armed once the row is held: a lock that comes late is held no shorter.
    const holdLimit = setTimeout(() => released.resolve(), holdLimitMs);
    try {
      locked.resolve();
      await released.promise;
    } finally {
      clearTimeout(holdLimit);
    }
  });
  // A failed lock ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  return { locked: locked.promise, release: () => released.resolve(), done };
}

test('the row read back is the record', async () => {
  const record = aRecord();
  await insertCall(db, record);
  expect(await rowsOfAttempt()).toEqual([record]);
});

test('an attempt holds a row for each of its calls', async () => {
  const first = aRecord();
  const second = aRecord({ seq: 2, repaired: false, response: null, errorDetail: null });
  await insertCall(db, first);
  await insertCall(db, second);
  expect(await rowsOfAttempt()).toEqual([first, second]);
});

test('a record changed while it is written leaves the row as it was given', async () => {
  const record = aRecord();
  const given = { ...record };
  const written = insertCall(db, record);
  record.seq = 9;
  record.modelId = 'vendor/model-b';
  record.response = null;
  await written;
  expect(await rowsOfAttempt()).toEqual([given]);
});

test('a second row of the same number is refused, and the first stays', async () => {
  const first = aRecord();
  await insertCall(db, first);
  const again = insertCall(db, aRecord({ modelId: 'vendor/model-b' }));
  await expect(again).rejects.toHaveProperty('cause.code', UNIQUE_VIOLATION);
  expect(await rowsOfAttempt()).toEqual([first]);
});

test('a row of an attempt that went with its job is refused', async () => {
  await db.delete(jobs).where(eq(jobs.id, claimed.job.id));
  const written = insertCall(db, aRecord());
  await expect(written).rejects.toHaveProperty('cause.code', FOREIGN_KEY_VIOLATION);
});

test('a row that waits for its attempt, held by another transaction, gives up after five seconds', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const held = heldAttempt();
  try {
    await held.locked;
    const startedMs = performance.now();
    const written = insertCall(db, aRecord());
    await expect(written).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(CALL_LOG_LOCK_WAIT_LIMIT_MS);
    expect(await rowsOfAttempt()).toEqual([]);
  } finally {
    held.release();
    await held.done;
  }
});

test('a lock that comes late is still held for its whole limit', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const first = heldAttempt();
  try {
    await first.locked;
    const second = heldAttempt(SHORT_HOLD_MS);
    try {
      await delay(LATE_LOCK_MS);
      first.release();
      await first.done;
      await second.locked;
      const written = insertCall(db, aRecord());
      await expect(written).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    } finally {
      second.release();
      await second.done;
    }
  } finally {
    first.release();
    await first.done;
  }
});
