import { randomUUIDv7 } from 'node:crypto';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobAttempts, jobs, modelCalls } from '../../../database/index.ts';
import type { Claimed } from '../../../queue/index.ts';
import type { HeldLock } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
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
 * The attempt's row locked for update by a transaction of another connection, until released:
 * heldLock says for how long at most. Release it in a finally.
 */
function heldAttempt(): HeldLock<void> {
  return heldLock(db, async (transaction) => {
    await transaction
      .select({ attemptId: jobAttempts.attemptId })
      .from(jobAttempts)
      .where(eq(jobAttempts.attemptId, claimed.attemptId))
      .for('update');
  });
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
