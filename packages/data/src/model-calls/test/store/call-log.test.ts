import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobAttempts, jobs, modelCalls } from '../../../database/index.ts';
import type { Claimed } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { answeredBetween, insertCall } from '../../store/call-log.ts';
import type { CallOutcome, CallRecord } from '../../types/model-calls.ts';
import {
  closeCallsDatabase,
  heldCallLog,
  openCallsDatabase,
  otherWorkspace,
} from '../calls-database.ts';

/** PostgreSQL's code for a row whose key another row already holds. */
const UNIQUE_VIOLATION = '23505';
/** PostgreSQL's code for a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
/** PostgreSQL's code for a statement that ran past the time allowed. */
const QUERY_CANCELED = '57014';
// Not the log's own limit: one shortened by mistake would move the test's bound with it.
const ROW_WAIT_MS = 5000;

/**
 * How long a holder of the attempt's row waits to have it, unless its test gives it a limit of its
 * own; the database ends that wait.
 */
const LOCK_TAKEN_LIMIT_MS = 20_000;
// The longest the attempt's row stays held: past the log's own limit on a wait for it, so that
// the limit ends the wait first, also on a loaded machine.
const ROW_HOLD_LIMIT_MS = 30_000;
// Past the wait for the row and the hold of it, so that a wait the log does not end fails with
// its own reason. The late lock fits in too: its second holder waits 34 s and holds 16 s at most.
const HELD_TEST_TIMEOUT_MS = LOCK_TAKEN_LIMIT_MS + ROW_HOLD_LIMIT_MS + 20_000;

// How long a second holder goes on waiting for the first, from the moment its wait is seen. The
// first holder is released after at most 10 s of the look and these 14 s, within its 30 s.
const LATE_LOCK_MS = 14_000;
// Counted from the hold's start it is past the log's five seconds by eleven, and within those
// eleven the write has to start its wait; counted from the start of its wait for the row, at
// most two seconds of it would be left.
const SHORT_HOLD_MS = 16_000;

/** How often the late-lock test looks for the second holder's wait. */
const LOCK_POLL_MS = 50;
// Under a full run a new connection and the holder's two statements take seconds.
const LOCK_WAITER_LIMIT_MS = 10_000;
// How long the second holder waits to have the row. The database counts it from the statement that
// waits, so it runs on while that wait is looked for and through the late moment after it; the
// last 10 s are for the first holder's release.
const LATE_LOCK_TAKEN_LIMIT_MS = LOCK_WAITER_LIMIT_MS + LATE_LOCK_MS + 10_000;

let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;
let claimNew: () => Promise<Claimed>;
let claimed: Claimed;

beforeAll(async () => {
  const opened = await openCallsDatabase();
  ({ db, workspaceId, claimNew } = opened);
  otherWorkspaceId = await otherWorkspace(db, opened.userId);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  claimed = await claimNew();
}, TEST_ROWS_TIMEOUT_MS);

/** A call of the test's attempt with a value of its own in every column. */
function aRecord(fields: Partial<CallRecord> = {}): CallRecord {
  return {
    attemptId: claimed.attemptId,
    seq: 1,
    field: 'strong',
    generation: 3,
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
 * for the hold limit at most, counted from the moment the row is held. The wait for the row before
 * that ends at the taken limit. Release it in a finally.
 */
function heldAttempt({
  takenLimitMs = LOCK_TAKEN_LIMIT_MS,
  holdLimitMs = ROW_HOLD_LIMIT_MS,
} = {}): {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
} {
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    await transaction.execute(sql.raw(`set local lock_timeout = ${takenLimitMs}`));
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

/**
 * Waits until a request of this database waits on a lock. Each look is a query of its own outside
 * any transaction: inside one, PostgreSQL shows the same picture of its sessions again.
 */
async function waitForLockWaiter(): Promise<void> {
  const deadline = Date.now() + LOCK_WAITER_LIMIT_MS;
  while (Date.now() < deadline) {
    const result = await db.execute(
      sql`select count(*) as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and backend_type = 'client backend'`,
    );
    const waiting = Number(result.rows[0]?.waiting ?? 0);
    if (waiting > 0) {
      return;
    }
    await delay(LOCK_POLL_MS);
  }
  throw new Error(`no request waited on a lock within ${LOCK_WAITER_LIMIT_MS} ms`);
}

test('the row read back is the record, and its id is given', async () => {
  const record = aRecord();
  const id = await insertCall(db, record);
  expect(await rowsOfAttempt()).toEqual([record]);
  const [row] = await db
    .select({ attemptId: modelCalls.attemptId })
    .from(modelCalls)
    .where(eq(modelCalls.id, id));
  expect(row).toEqual({ attemptId: claimed.attemptId });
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
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(ROW_WAIT_MS);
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
    const second = heldAttempt({
      takenLimitMs: LATE_LOCK_TAKEN_LIMIT_MS,
      holdLimitMs: SHORT_HOLD_MS,
    });
    try {
      await waitForLockWaiter();
      await delay(LATE_LOCK_MS);
      first.release();
      await first.done;
      await second.locked;
      const written = insertCall(db, aRecord());
      await expect(written).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    } finally {
      // The first one too: a second holder left waiting behind it would end by its own lock error,
      // which would stand in place of the reason the test failed for.
      first.release();
      second.release();
      await second.done;
    }
  } finally {
    first.release();
    await first.done;
  }
});

/** A call of the log: whose, how it ended, and what of it is not as in the call that asks. */
interface LoggedCall {
  /** The job that asks, another of its workspace, or one of another workspace. */
  of: 'asking' | 'another' | 'elsewhere';
  outcome: CallOutcome;
  field?: ModelField;
  /** Null: a row from before the log kept the count. */
  generation?: number | null;
}

const ASKED_GENERATION = 3;
/** The call the proof is asked for. */
const ASKING: LoggedCall = { of: 'asking', outcome: 'transient' };
const FAILURE: LoggedCall = { of: 'asking', outcome: 'rate_limit' };
const ANSWER: LoggedCall = { of: 'another', outcome: 'ok' };

/** Writes the calls in their order, each of an attempt of its own; gives what the proof is asked. */
async function logged(calls: readonly LoggedCall[]) {
  const newJob = async (ofWorkspace: string): Promise<number> => {
    const job = { workspaceId: ofWorkspace, kind: 'logged', scope: randomUUIDv7() };
    const [row] = await db
      .insert(jobs)
      .values({ ...job, status: 'queued' })
      .returning({ id: jobs.id });
    return row?.id ?? 0;
  };
  const jobIds = {
    asking: await newJob(workspaceId),
    another: await newJob(workspaceId),
    elsewhere: await newJob(otherWorkspaceId),
  };
  let callId = 0;
  for (const call of calls) {
    const { of, outcome, field = 'strong', generation = ASKED_GENERATION } = call;
    const attemptId = randomUUIDv7();
    const attempt = { attemptId, jobId: jobIds[of], worker: 'w', status: 'ok' } as const;
    await db.insert(jobAttempts).values(attempt);
    const [row] = await db
      .insert(modelCalls)
      .values({ ...aRecord({ attemptId, outcome, field }), generation })
      .returning({ id: modelCalls.id });
    if (call === ASKING) {
      callId = row?.id ?? 0;
    }
  }
  const asked = { workspaceId, jobId: jobIds.asking, field: 'strong' } as const;
  return { ...asked, generation: ASKED_GENERATION, callId };
}

describe('an answer to another job between two failures of a job', () => {
  test.each<{ case: string; calls: LoggedCall[]; isThere: boolean }>([
    { case: 'is there', calls: [FAILURE, ANSWER, ASKING], isThere: true },
    {
      case: 'is one that could not be used too',
      calls: [FAILURE, { ...ANSWER, outcome: 'refusal' }, ASKING],
      isThere: true,
    },
    { case: 'needs an earlier failure', calls: [ANSWER, ASKING], isThere: false },
    {
      case: 'is no call that was stopped',
      calls: [FAILURE, { ...ANSWER, outcome: 'aborted' }, ASKING],
      isThere: false,
    },
    {
      case: "is no other job's failure of the service",
      calls: [FAILURE, { ...ANSWER, outcome: 'timeout' }, ASKING],
      isThere: false,
    },
    {
      case: 'is not one from before the earlier failure',
      calls: [ANSWER, FAILURE, ASKING],
      isThere: false,
    },
    {
      case: 'is not one that came after the call that asks',
      calls: [FAILURE, ASKING, ANSWER],
      isThere: false,
    },
    {
      case: 'is not one from before the newest of two earlier failures',
      calls: [FAILURE, ANSWER, FAILURE, ASKING],
      isThere: false,
    },
    {
      case: 'is not one of another field',
      calls: [FAILURE, { ...ANSWER, field: 'junior' }, ASKING],
      isThere: false,
    },
    {
      case: 'is not one of another workspace',
      calls: [FAILURE, { ...ANSWER, of: 'elsewhere' }, ASKING],
      isThere: false,
    },
    {
      case: "is not the job's own",
      calls: [FAILURE, { ...ANSWER, of: 'asking' }, ASKING],
      isThere: false,
    },
    {
      case: "does not count from another job's failure",
      calls: [{ ...FAILURE, of: 'another' }, ANSWER, ASKING],
      isThere: false,
    },
    {
      case: 'does not count from a call of the job that the service answered',
      calls: [{ ...FAILURE, outcome: 'refusal' }, ANSWER, ASKING],
      isThere: false,
    },
    {
      case: 'does not count from a failure of another field',
      calls: [{ ...FAILURE, field: 'junior' }, ANSWER, ASKING],
      isThere: false,
    },
    {
      case: 'does not count from a failure under other settings',
      calls: [{ ...FAILURE, generation: 2 }, ANSWER, ASKING],
      isThere: false,
    },
    {
      case: 'is not one under other settings',
      calls: [FAILURE, { ...ANSWER, generation: 2 }, ASKING],
      isThere: false,
    },
    {
      case: 'does not count from a failure whose settings are not known',
      calls: [{ ...FAILURE, generation: null }, ANSWER, ASKING],
      isThere: false,
    },
    {
      case: 'is not one whose settings are not known',
      calls: [FAILURE, { ...ANSWER, generation: null }, ASKING],
      isThere: false,
    },
  ])('$case: $isThere', async ({ calls, isThere }) => {
    expect(await answeredBetween(db, await logged(calls))).toBe(isThere);
  });

  test('is looked for as it was asked, though the caller changes its question meanwhile', async () => {
    const asked: Parameters<typeof answeredBetween>[1] = await logged([FAILURE, ANSWER, ASKING]);
    const reading = answeredBetween(db, asked);
    asked.workspaceId = otherWorkspaceId;
    asked.jobId = 0;
    asked.field = 'junior';
    asked.generation = 0;
    asked.callId = 0;
    expect(await reading).toBe(true);
  });

  // Without a limit of its own the reading would wait for the log until the lock is let go, and
  // then answer.
  test('is looked for no longer than the limit of the reading', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const asked = await logged([FAILURE, ANSWER, ASKING]);
    const held = heldCallLog(db);
    try {
      await held.locked;
      const reading = answeredBetween(db, asked);
      await expect(reading).rejects.toHaveProperty('cause.code', QUERY_CANCELED);
    } finally {
      held.release();
      await held.done;
    }
  });
});
