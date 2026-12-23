import { randomUUIDv7 } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { createQueue } from '../../store/queue.ts';
import { StaleBasisError } from '../../tools/stale-basis.ts';
import type {
  AttemptUsage,
  CheckpointWrite,
  Claimed,
  FailOptions,
  JobBasis,
  JobFilter,
  JobWrite,
  Queue,
} from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from '../queue-database.ts';

const START_MS = 1_000_000;
// How long an attempt works on its job before it completes it.
const WORK_MS = 500;
const EVERY_JOB: JobFilter = {};
const EVERY_USAGE_FIELD: Required<AttemptUsage> = {
  serviceId: randomUUIDv7(),
  modelId: 'model-a',
  inputTokens: 1200,
  cachedInputTokens: 300,
  outputTokens: 450,
  costUsd: 0.125,
  calls: 3,
  unreadable: 1,
  repaired: 2,
};
// The versions a job is made from, before and after a change to one of them.
const FIRST_BASIS: JobBasis = { card: '1' };
const CHANGED_BASIS: JobBasis = { card: '2' };
const STALE_REASON = 'card 1 is now 2';
// Why a job given up stands: it cannot be divided further.
const GIVE_UP_REASON = 'one line, nowhere to split';
// The deaths of earlier workers a running job is given by hand: the returns that count them are
// the lead's, and their tests hold them.
const EARLIER_DEATHS = 2;

let database: QueueDatabase;
let db: Database;
let clock: number;
let queue: Queue;
// The versions as they stand now: a completing write compares its job's basis with them.
let currentBasis: JobBasis;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  clock = START_MS;
  queue = createQueue(db, () => clock);
  currentBasis = FIRST_BASIS;
}, TEST_ROWS_TIMEOUT_MS);

const noWrite: JobWrite = async () => {};

/** The caller's write of a job of another scope, through the operation's own transaction. */
const insertOtherJob: JobWrite = async (transaction) => {
  await transaction.insert(jobs).values({
    workspaceId: database.workspaceId,
    kind: 'translate',
    scope: 'other',
    status: 'queued',
  });
};

/** The same write, and then a failure: what it wrote must not stay. */
const failingWrite: JobWrite = async (transaction) => {
  await insertOtherJob(transaction);
  throw new Error('disk full');
};

/**
 * The completing write of the claimed job: it writes, and then finds the job's basis out of date
 * when it is not the current versions.
 */
function basisCheckedWrite(claimed: Claimed): JobWrite {
  return async (transaction) => {
    await insertOtherJob(transaction);
    if (!isDeepStrictEqual(claimed.job.basis, currentBasis)) {
      throw new StaleBasisError(STALE_REASON);
    }
  };
}

test('a write that throws rolls the job back', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  await expect(queue.complete(claimed, failingWrite)).rejects.toThrow('disk full');
  expect((await queue.counts(EVERY_JOB)).running).toBe(1);
  expect(await db.$count(jobs)).toBe(1);
});

test('the write and the job’s end are made together', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  clock += WORK_MS;
  expect(await queue.complete(claimed, insertOtherJob)).toBe('done');
  expect(await db.$count(jobs)).toBe(2);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'done',
    errorClass: null,
    leaseUntil: null,
    finishedAt: new Date(clock),
    attemptId: claimed.attemptId,
  });
});

test('every field of the usage lands on the attempt, and its cost on the job', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  clock += WORK_MS;
  expect(await queue.complete(claimed, noWrite, EVERY_USAGE_FIELD)).toBe('done');
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
    status: 'ok',
    endedAt: new Date(clock),
    ...EVERY_USAGE_FIELD,
  });
  expect((await jobRow(db, id)).costUsd).toBe(EVERY_USAGE_FIELD.costUsd);
});

test('an attempt whose lease ran out, with no other claimer, still completes', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  clock += LEASE_MS + 1;
  expect(await queue.complete(claimed, noWrite)).toBe('done');
});

test('a long job handed back waits with where it stands', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const first = await claimOne(queue);
  expect(await queue.checkpoint(first, { read: 300 }, noWrite)).toBe(true);
  const usage: AttemptUsage = { modelId: 'm', outputTokens: 70, costUsd: 0.25 };
  expect(await queue.handBack(first, usage)).toBe(true);
  expect((await attemptOf(db, first.attemptId)).status).toBe('ok');
  const second = await claimOne(queue);
  expect(second.job).toMatchObject({ id, checkpoint: { read: 300 }, attempts: 1 });
  expect((await jobRow(db, id)).costUsd).toBe(0.25);
  expect(await queue.handBack(first)).toBe(false);
  expect((await jobRow(db, id)).costUsd).toBe(0.25);
  expect((await queue.counts(EVERY_JOB)).running).toBe(1);
});

test('a checkpoint by an attempt that lost the job is false, and its write never runs', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const running = await claimOne(queue);
  await queue.cancel(id);
  expect(await queue.checkpoint(running, { read: 300 }, failingWrite)).toBe(false);
  expect((await jobRow(db, id)).checkpoint).toBeNull();
  expect(await db.$count(jobs)).toBe(1);
});

test('a checkpoint whose write throws leaves no checkpoint and no row of the write', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  await expect(queue.checkpoint(claimed, { read: 300 }, failingWrite)).rejects.toThrow('disk full');
  expect((await jobRow(db, id)).checkpoint).toBeNull();
  expect(await db.$count(jobs)).toBe(1);
});

test('a checkpoint whose write gives a place stores that one, with the rows of the write', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const placingWrite: CheckpointWrite = async (transaction) => {
    await insertOtherJob(transaction);
    return { read: 280 };
  };
  expect(await queue.checkpoint(claimed, { read: 300 }, placingWrite)).toBe(true);
  expect((await jobRow(db, id)).checkpoint).toEqual({ read: 280 });
  expect(await db.$count(jobs)).toBe(2);
});

test('a hand-back keeps the basis and leaves the job with no attempt and no lease', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
  const claimed = await claimOne(queue);
  expect(await queue.handBack(claimed)).toBe(true);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    attemptId: null,
    leaseUntil: null,
    basis: { card: '1' },
  });
});

test.each<{
  case: string;
  end: (claimed: Claimed) => Promise<unknown>;
  answer: unknown;
  workerDeaths: number;
}>([
  {
    case: 'a failure that waits again starts it over',
    end: (claimed) => queue.fail(claimed, 'transient', { retry: true }),
    answer: 'queued',
    workerDeaths: 0,
  },
  {
    case: 'a failure that waits again in place of a hand-back keeps it',
    end: (claimed) => queue.fail(claimed, 'internal', { retry: true, keepsWorkerDeaths: true }),
    answer: 'queued',
    workerDeaths: EARLIER_DEATHS,
  },
  {
    case: 'a failure that stands keeps it',
    end: (claimed) => queue.fail(claimed, 'refusal', { retry: false }),
    answer: 'failed',
    workerDeaths: EARLIER_DEATHS,
  },
  {
    case: 'a hand-back keeps it',
    end: (claimed) => queue.handBack(claimed),
    answer: true,
    workerDeaths: EARLIER_DEATHS,
  },
  {
    case: 'a checkpoint keeps it',
    end: (claimed) => queue.checkpoint(claimed, { read: 300 }, noWrite),
    answer: true,
    workerDeaths: EARLIER_DEATHS,
  },
  {
    case: 'a completion keeps it',
    end: (claimed) => queue.complete(claimed, noWrite),
    answer: 'done',
    workerDeaths: EARLIER_DEATHS,
  },
])('the count of worker deaths: $case', async ({ end, answer, workerDeaths }) => {
  const id = await queue.enqueue(database.job('translate', 's'));
  await db.update(jobs).set({ workerDeaths: EARLIER_DEATHS }).where(eq(jobs.id, id));
  const claimed = await claimOne(queue);
  expect(await end(claimed)).toBe(answer);
  expect((await jobRow(db, id)).workerDeaths).toBe(workerDeaths);
});

test('a failed attempt can requeue the job', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const first = await claimOne(queue);
  expect(await queue.fail(first, 'transient', { retry: true })).toBe('queued');
  const second = await claimOne(queue);
  expect(second.job.attempts).toBe(2);
});

test('putting back a job finished meanwhile changes nothing', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  expect(await queue.complete(claimed, noWrite, { modelId: 'm', costUsd: 0.5 })).toBe('done');
  const lateFailure = { retry: true, usage: { costUsd: 0.5 } };
  expect(await queue.fail(claimed, 'aborted', lateFailure)).toBe('lost');
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('ok');
  expect((await jobRow(db, id)).costUsd).toBe(0.5);
  const counted = await queue.counts(EVERY_JOB);
  expect(counted).toMatchObject({ done: 1, queued: 0 });
});

test('a job that failed once keeps no error', async () => {
  const completedId = await queue.enqueue(database.job('translate', 'a'));
  const handedBackId = await queue.enqueue(database.job('translate', 'b'));
  for (const worker of ['w1', 'w2']) {
    const claimed = await claimOne(queue, worker);
    expect(await queue.fail(claimed, 'transient', { retry: true })).toBe('queued');
  }
  const completing = await claimOne(queue, 'w1');
  const handingBack = await claimOne(queue, 'w2');
  expect(completing.job.id).toBe(completedId);
  expect(await queue.complete(completing, noWrite)).toBe('done');
  expect(await queue.handBack(handingBack)).toBe(true);
  expect((await jobRow(db, completedId)).errorClass).toBeNull();
  expect((await jobRow(db, handedBackId)).errorClass).toBeNull();
});

test('a failed attempt that may not retry closes the job as failed, with the give-up write', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, onGiveUp: insertOtherJob };
  expect(await queue.fail(claimed, 'internal', failure)).toBe('failed');
  expect(await jobRow(db, id)).toMatchObject({
    status: 'failed',
    errorClass: 'internal',
    finishedAt: null,
  });
  expect(await db.$count(jobs)).toBe(2);
});

test('a give-up write that throws leaves the job and its attempt running', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, onGiveUp: failingWrite };
  await expect(queue.fail(claimed, 'internal', failure)).rejects.toThrow('disk full');
  expect((await jobRow(db, id)).status).toBe('running');
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('running');
  expect(await db.$count(jobs)).toBe(1);
});

test('each failed attempt keeps what it spent, and the job sums it', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const failures: FailOptions[] = [
    { retry: true, usage: { calls: 1, inputTokens: 100, outputTokens: 10, costUsd: 0.125 } },
    { retry: true, usage: { calls: 2, inputTokens: 200, outputTokens: 20, costUsd: 0.25 } },
    { retry: false, usage: { calls: 3, inputTokens: 300, outputTokens: 30, costUsd: 0.5 } },
  ];
  for (const failure of failures) {
    const claimed = await claimOne(queue);
    expect(await queue.fail(claimed, 'provider.timeout', failure)).toBe(
      failure.retry ? 'queued' : 'failed',
    );
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
      status: 'error',
      errorClass: 'provider.timeout',
      ...failure.usage,
    });
  }
  expect(await jobRow(db, id)).toMatchObject({ status: 'failed', attempts: 3, costUsd: 0.875 });
});

test('a job with nowhere to split stands with its reason', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, reason: GIVE_UP_REASON };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('failed');
  expect(await jobRow(db, id)).toMatchObject({
    status: 'failed',
    errorClass: 'truncated',
    closedReason: GIVE_UP_REASON,
  });
});

test('a failed attempt that may retry leaves the job no reason', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: true, reason: GIVE_UP_REASON };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('queued');
  expect(await jobRow(db, id)).toMatchObject({ status: 'queued', closedReason: null });
});

test('a requeue of a job given up with a reason clears the reason', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, reason: GIVE_UP_REASON };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('failed');
  expect((await jobRow(db, id)).closedReason).toBe(GIVE_UP_REASON);
  expect(await queue.requeue(database.job('translate', 's'))).toBe(id);
  expect(await jobRow(db, id)).toMatchObject({ status: 'queued', closedReason: null });
});

test('a job given up while asked to run again starts over with no reason', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  await queue.requeue(database.job('translate', 's'));
  const failure = { retry: false, reason: GIVE_UP_REASON };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('queued');
  expect(await jobRow(db, id)).toMatchObject({ status: 'queued', closedReason: null });
});

test('a reason holding a null character is refused before anything is written', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, reason: 'a\u0000b' };
  await expect(queue.fail(claimed, 'truncated', failure)).rejects.toThrow(TypeError);
  expect(await jobRow(db, id)).toMatchObject({ status: 'running', closedReason: null });
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('running');
});

test('a late word of a lost attempt keeps what it spent, whatever its reason holds', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  await queue.cancel(id);
  const usage: AttemptUsage = { modelId: 'm', costUsd: 0.25 };
  const failure = { retry: false, reason: 'a\u0000b', usage };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('lost');
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'discarded', ...usage });
  expect((await jobRow(db, id)).costUsd).toBe(0.25);
});

test('a failed attempt that may retry is not refused for a reason that is not written', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: true, reason: 'a\u0000b' };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('queued');
  expect(await jobRow(db, id)).toMatchObject({ status: 'queued', closedReason: null });
});

test.each(['', '  '])('a blank reason %j is refused before anything is written', async (reason) => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failure = { retry: false, reason };
  await expect(queue.fail(claimed, 'truncated', failure)).rejects.toThrow(TypeError);
  expect(await jobRow(db, id)).toMatchObject({ status: 'running', closedReason: null });
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('running');
});

test.each(['', '  '])(
  'a failed attempt that may retry is not refused for a blank reason %j',
  async (reason) => {
    const id = await queue.enqueue(database.job('translate', 's'));
    const claimed = await claimOne(queue);
    const failure = { retry: true, reason };
    expect(await queue.fail(claimed, 'truncated', failure)).toBe('queued');
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', closedReason: null });
  },
);

test('a job asked to run again is not refused for a reason that is not written', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  const claimed = await claimOne(queue);
  await queue.requeue(database.job('translate', 's', { basis: CHANGED_BASIS }));
  clock += WORK_MS;
  const usage: AttemptUsage = { modelId: 'm', costUsd: 0.25 };
  const failure = { retry: false, reason: 'a\u0000b', usage };
  expect(await queue.fail(claimed, 'truncated', failure)).toBe('queued');
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    basis: CHANGED_BASIS,
    closedReason: null,
    runAgain: false,
  });
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
    status: 'error',
    endedAt: new Date(clock),
    ...usage,
  });
});

test('a job whose basis changed while it waited closes as superseded, its write undone', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  currentBasis = CHANGED_BASIS;
  const claimed = await claimOne(queue);
  clock += WORK_MS;
  expect(await queue.complete(claimed, basisCheckedWrite(claimed))).toBe('stale');
  expect(await db.$count(jobs)).toBe(1);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'superseded',
    closedReason: STALE_REASON,
    errorClass: null,
    leaseUntil: null,
    finishedAt: new Date(clock),
  });
  expect((await queue.counts(EVERY_JOB)).superseded).toBe(1);
});

test('a job whose basis did not change is done, with its write', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  const claimed = await claimOne(queue);
  expect(await queue.complete(claimed, basisCheckedWrite(claimed))).toBe('done');
  expect(await db.$count(jobs)).toBe(2);
  expect(await jobRow(db, id)).toMatchObject({ status: 'done', closedReason: null });
});

test('an attempt whose job went stale keeps what it spent', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  currentBasis = CHANGED_BASIS;
  const claimed = await claimOne(queue);
  clock += WORK_MS;
  const write = basisCheckedWrite(claimed);
  expect(await queue.complete(claimed, write, EVERY_USAGE_FIELD)).toBe('stale');
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
    status: 'ok',
    endedAt: new Date(clock),
    ...EVERY_USAGE_FIELD,
  });
  expect((await jobRow(db, id)).costUsd).toBe(EVERY_USAGE_FIELD.costUsd);
});

test('a later word of an attempt whose job went stale changes nothing', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  currentBasis = CHANGED_BASIS;
  const claimed = await claimOne(queue);
  const write = basisCheckedWrite(claimed);
  expect(await queue.complete(claimed, write, { costUsd: 0.5 })).toBe('stale');
  const lateFailure = { retry: true, usage: { costUsd: 0.5 } };
  expect(await queue.fail(claimed, 'aborted', lateFailure)).toBe('lost');
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('ok');
  expect((await jobRow(db, id)).costUsd).toBe(0.5);
});

test('a job asked to run again whose basis went stale is queued again from the new basis', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  const first = await claimOne(queue);
  currentBasis = CHANGED_BASIS;
  await queue.requeue(database.job('translate', 's', { basis: CHANGED_BASIS }));
  expect(await queue.complete(first, basisCheckedWrite(first))).toBe('stale');
  expect(await db.$count(jobs)).toBe(1);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    basis: CHANGED_BASIS,
    closedReason: null,
    attempts: 0,
  });
  const second = await claimOne(queue);
  expect(await queue.complete(second, basisCheckedWrite(second))).toBe('done');
});

test('a job closed as stale no longer stands for its key', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: FIRST_BASIS }));
  currentBasis = CHANGED_BASIS;
  const claimed = await claimOne(queue);
  expect(await queue.complete(claimed, basisCheckedWrite(claimed))).toBe('stale');
  const next = await queue.enqueue(database.job('translate', 's', { basis: CHANGED_BASIS }));
  expect(next).not.toBe(id);
  expect(await jobRow(db, id)).toMatchObject({ status: 'superseded', closedReason: STALE_REASON });
});

test('a write that finds its basis stale after PostgreSQL refused one of its statements', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const write: JobWrite = async (transaction) => {
    await insertOtherJob(transaction);
    // The unique index refuses a second job of the same key, and the write reads that refusal as
    // its basis gone out of date.
    await insertOtherJob(transaction).catch(() => {
      throw new StaleBasisError(STALE_REASON);
    });
  };
  expect(await queue.complete(claimed, write)).toBe('stale');
  expect(await db.$count(jobs)).toBe(1);
  expect(await jobRow(db, id)).toMatchObject({ status: 'superseded', closedReason: STALE_REASON });
});

test('a write whose error only wraps a stale basis rejects with that error', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const cause = new StaleBasisError(STALE_REASON);
  const wrapping = new Error('the check of the basis failed', { cause });
  const write: JobWrite = async (transaction) => {
    await insertOtherJob(transaction);
    throw wrapping;
  };
  await expect(queue.complete(claimed, write)).rejects.toBe(wrapping);
  expect(await jobRow(db, id)).toMatchObject({ status: 'running', closedReason: null });
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('running');
  expect(await db.$count(jobs)).toBe(1);
});

test('a stale basis found by a checkpoint or a give-up write is an ordinary error', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const stale = new StaleBasisError(STALE_REASON);
  const staleWrite: JobWrite = async () => {
    throw stale;
  };
  await expect(queue.checkpoint(claimed, { read: 300 }, staleWrite)).rejects.toBe(stale);
  const failure = { retry: false, onGiveUp: staleWrite };
  await expect(queue.fail(claimed, 'internal', failure)).rejects.toBe(stale);
  expect(await jobRow(db, id)).toMatchObject({ status: 'running', checkpoint: null });
  expect((await attemptOf(db, claimed.attemptId)).status).toBe('running');
});
