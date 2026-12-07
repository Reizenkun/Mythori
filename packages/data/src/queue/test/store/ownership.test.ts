import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { LOCK_WAIT_LIMIT_MS } from '../../store/ownership.ts';
import { createQueue } from '../../store/queue.ts';
import type { AttemptUsage, Claimed, JobFilter, JobWrite, Queue } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LEASE_MS,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
} from '../queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
// How long an attempt goes on after it lost its job, before its late word comes.
const LATE_MS = 500;
const EVERY_JOB: JobFilter = {};
// Longer than the queue's wait for a row, so that the wait's own limit ends it first.
const HELD_TEST_TIMEOUT_MS = 15_000;

let database: QueueDatabase;
let db: Database;
let clock: number;
let queue: Queue;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  clock = START_MS;
  queue = createQueue(db, () => clock);
});

const noWrite: JobWrite = async () => {};

/** One job taken by w1 on a short lease, and taken again by w2 once that lease has run out. */
async function staleAndFresh(): Promise<{ stale: Claimed; fresh: Claimed }> {
  await queue.enqueue(database.job('translate', 's'));
  const stale = await queue.claim('w1', EVERY_JOB, SHORT_LEASE_MS);
  if (stale === null) {
    throw new Error('w1 took no job');
  }
  clock += SHORT_LEASE_MS + 1;
  const fresh = await claimOne(queue, 'w2');
  return { stale, fresh };
}

/** What an attempt reports when its model has no known price: what it read and wrote, no cost. */
const NO_COST_USAGE: AttemptUsage = { inputTokens: 100, outputTokens: 20, calls: 2 };

/** What an attempt reports when its model has a price: what it read and wrote, and its cost. */
const PRICED_USAGE: AttemptUsage = { ...NO_COST_USAGE, costUsd: 0.25 };

/** An attempt that lost its job, and whose late answer reported usage with no cost. */
async function lostWithUsageButNoCost(): Promise<Claimed> {
  const { stale } = await staleAndFresh();
  expect(await queue.complete(stale, noWrite, NO_COST_USAGE)).toBe('lost');
  expect(await attemptOf(db, stale.attemptId)).toMatchObject({ ...NO_COST_USAGE, costUsd: null });
  return stale;
}

test('a late answer from a lost attempt writes nothing', async () => {
  const { stale, fresh } = await staleAndFresh();
  let writes = 0;
  const write: JobWrite = async () => {
    writes += 1;
  };
  expect(await queue.complete(stale, write)).toBe('lost');
  expect((await attemptOf(db, stale.attemptId)).status).toBe('discarded');
  expect(await queue.complete(fresh, write)).toBe('done');
  expect(writes).toBe(1);
  expect((await queue.counts(EVERY_JOB)).done).toBe(1);
});

test('complete after a cancel is lost', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const running = await claimOne(queue);
  await queue.cancel(running.job.id);
  const failingWrite: JobWrite = async () => {
    throw new Error('the write of a lost attempt ran');
  };
  expect(await queue.complete(running, failingWrite)).toBe('lost');
  expect((await queue.counts(EVERY_JOB)).cancelled).toBe(1);
});

test('an attempt that lost its job keeps what it spent, once', async () => {
  const { stale, fresh } = await staleAndFresh();
  expect(await queue.complete(stale, noWrite, { costUsd: 0.25 })).toBe('lost');
  const lateFailure = { retry: true, usage: { costUsd: 0.25 } };
  expect(await queue.fail(stale, 'aborted', lateFailure)).toBe('lost');
  expect(await queue.complete(fresh, noWrite, { costUsd: 0.5 })).toBe('done');
  expect(await attemptOf(db, stale.attemptId)).toMatchObject({
    costUsd: 0.25,
    status: 'discarded',
  });
  expect((await jobRow(db, fresh.job.id)).costUsd).toBe(0.75);
});

test('a later fail with no usage keeps what a lost attempt spent without a known price', async () => {
  const stale = await lostWithUsageButNoCost();
  const before = await jobRow(db, stale.job.id);
  expect(await queue.fail(stale, 'aborted', { retry: true })).toBe('lost');
  expect(await attemptOf(db, stale.attemptId)).toMatchObject({ ...NO_COST_USAGE, costUsd: null });
  expect((await jobRow(db, stale.job.id)).costUsd).toBe(before.costUsd);
});

test('a later hand-back with no usage keeps what a lost attempt spent without a known price', async () => {
  const stale = await lostWithUsageButNoCost();
  const before = await jobRow(db, stale.job.id);
  expect(await queue.handBack(stale)).toBe(false);
  expect(await attemptOf(db, stale.attemptId)).toMatchObject({ ...NO_COST_USAGE, costUsd: null });
  expect((await jobRow(db, stale.job.id)).costUsd).toBe(before.costUsd);
});

test('a lost attempt keeps the error a later word names after its cost is recorded', async () => {
  const { stale } = await staleAndFresh();
  const before = await jobRow(db, stale.job.id);
  expect(await queue.complete(stale, noWrite, PRICED_USAGE)).toBe('lost');
  clock += LATE_MS;
  const lateFailure = { retry: true, usage: { costUsd: 0.5, inputTokens: 999 } };
  expect(await queue.fail(stale, 'aborted', lateFailure)).toBe('lost');
  expect(await attemptOf(db, stale.attemptId)).toMatchObject({
    ...PRICED_USAGE,
    status: 'discarded',
    errorClass: 'aborted',
  });
  expect((await jobRow(db, stale.job.id)).costUsd).toBe(before.costUsd + 0.25);
});

test('a later word that names no error leaves a lost attempt’s recorded cost as it was', async () => {
  const { stale } = await staleAndFresh();
  const before = await jobRow(db, stale.job.id);
  expect(await queue.complete(stale, noWrite, PRICED_USAGE)).toBe('lost');
  const recorded = await attemptOf(db, stale.attemptId);
  clock += LATE_MS;
  expect(await queue.handBack(stale)).toBe(false);
  expect(await attemptOf(db, stale.attemptId)).toEqual(recorded);
  expect((await jobRow(db, stale.job.id)).costUsd).toBe(before.costUsd + 0.25);
});

test('an attempt whose job row is gone is lost', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const running = await claimOne(queue);
  await db.delete(jobs).where(eq(jobs.id, running.job.id));
  expect(await queue.complete(running, noWrite)).toBe('lost');
});

test('a job asked for again while it runs is queued again when it completes', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const first = await claimOne(queue);
  await queue.requeue(database.job('translate', 's'));
  expect(await jobRow(db, id)).toMatchObject({ status: 'running', runAgain: true });
  expect(await queue.complete(first, noWrite)).toBe('done');
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    attempts: 0,
    basis: null,
    runAgain: false,
    runAgainBasis: null,
  });
  const second = await claimOne(queue);
  expect(await queue.complete(second, noWrite)).toBe('done');
  expect((await jobRow(db, id)).status).toBe('done');
});

test('the second run starts with the basis the requeue gave', async () => {
  const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
  const first = await claimOne(queue);
  await db
    .update(jobs)
    .set({ checkpoint: { line: 7 } })
    .where(eq(jobs.id, id));
  await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
  expect(await queue.complete(first, noWrite)).toBe('done');
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    basis: { card: '2' },
    checkpoint: null,
    runAgainBasis: null,
  });
  const second = await claimOne(queue);
  expect(second.job).toMatchObject({ basis: { card: '2' }, attempts: 1 });
});

test('an attempt that hands back a cancelled job keeps what it spent', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const long = await claimOne(queue);
  await queue.cancel(id);
  expect(await queue.handBack(long, { costUsd: 0.0625 })).toBe(false);
  expect(await attemptOf(db, long.attemptId)).toMatchObject({
    costUsd: 0.0625,
    status: 'discarded',
  });
  expect((await jobRow(db, id)).costUsd).toBe(0.0625);
});

test('a job asked for again while it runs starts over when it is handed back', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const long = await claimOne(queue);
  expect(await queue.checkpoint(long, { read: 3 }, noWrite)).toBe(true);
  await queue.requeue(database.job('translate', 's'));
  expect(await queue.handBack(long)).toBe(true);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    attempts: 0,
    basis: null,
    checkpoint: null,
    runAgain: false,
  });
});

test('an attempt that fails after a cancel keeps what it spent, with its error', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const failing = await claimOne(queue);
  await queue.cancel(id);
  clock += LATE_MS;
  const failure = { retry: true, usage: { costUsd: 0.125 } };
  expect(await queue.fail(failing, 'provider.timeout', failure)).toBe('lost');
  expect(await attemptOf(db, failing.attemptId)).toMatchObject({
    status: 'discarded',
    costUsd: 0.125,
    errorClass: 'provider.timeout',
    endedAt: new Date(clock),
  });
  expect((await jobRow(db, id)).costUsd).toBe(0.125);
});

test('a job asked for again while it runs is queued again by a fail that would give it up', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const given = await claimOne(queue);
  await queue.requeue(database.job('translate', 's'));
  let givenUp = 0;
  const onGiveUp: JobWrite = async () => {
    givenUp += 1;
  };
  expect(await queue.fail(given, 'internal', { retry: false, onGiveUp })).toBe('queued');
  expect(givenUp).toBe(0);
  expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts: 0, errorClass: null });
});

test('a job reopened after a cancel refuses its old attempt', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const old = await claimOne(queue, 'w1');
  await queue.cancel(id);
  await queue.requeue(database.job('translate', 's'));
  const fresh = await claimOne(queue, 'w2');
  const before = await jobRow(db, id);
  const mustNotRun: JobWrite = async () => {
    throw new Error('a write of the old attempt ran');
  };
  expect(await queue.checkpoint(old, { read: 1 }, mustNotRun)).toBe(false);
  expect(await queue.complete(old, mustNotRun)).toBe('lost');
  expect(await queue.handBack(old)).toBe(false);
  const failure = { retry: true, onGiveUp: mustNotRun };
  expect(await queue.fail(old, 'aborted', failure)).toBe('lost');
  expect(await jobRow(db, id)).toEqual(before);
  expect(await queue.heartbeat(fresh, LEASE_MS)).toBe(true);
  expect((await attemptOf(db, fresh.attemptId)).status).toBe('running');
});

test('a job cancelled while asked for again, then requeued, runs once', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const first = await claimOne(queue, 'w1');
  await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
  await queue.cancel(id);
  await queue.requeue(database.job('translate', 's', { basis: { card: '3' } }));
  const second = await claimOne(queue, 'w2');
  expect(second.job.basis).toEqual({ card: '3' });
  expect(await queue.complete(second, noWrite)).toBe('done');
  expect(await jobRow(db, id)).toMatchObject({ status: 'done', runAgain: false });
  expect(await queue.complete(first, noWrite)).toBe('lost');
});

/** A write that reads the limit on a wait for a lock in its own transaction, and what it read. */
function lockWaitReader(): { write: JobWrite; shown: () => string | undefined } {
  let shown: string | undefined;
  const write: JobWrite = async (transaction) => {
    const result = await transaction.execute<{ lock_timeout: string }>(sql`show lock_timeout`);
    shown = result.rows[0]?.lock_timeout;
  };
  return { write, shown: () => shown };
}

test('a complete waits for the job’s row five seconds at most, its write included', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const reader = lockWaitReader();
  expect(await queue.complete(claimed, reader.write)).toBe('done');
  expect(reader.shown()).toBe('5s');
});

test('a checkpoint waits for the job’s row five seconds at most, its write included', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const reader = lockWaitReader();
  expect(await queue.checkpoint(claimed, { read: 1 }, reader.write)).toBe(true);
  expect(reader.shown()).toBe('5s');
});

test('a fail waits for the job’s row five seconds at most, its give-up write included', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const reader = lockWaitReader();
  const failure = { retry: false, onGiveUp: reader.write };
  expect(await queue.fail(claimed, 'internal', failure)).toBe('failed');
  expect(reader.shown()).toBe('5s');
});

test('a hand-back that waits for a row another transaction holds gives up after five seconds', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const before = await jobRow(db, id);
  const held = heldRow(db, id);
  try {
    await held.locked;
    const startedMs = performance.now();
    await expect(queue.handBack(claimed)).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
    expect(await jobRow(db, id)).toEqual(before);
  } finally {
    held.release();
    await held.done;
  }
});

test('a heartbeat that waits for a row another transaction holds gives up after five seconds', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const before = await jobRow(db, id);
  const held = heldRow(db, id);
  try {
    await held.locked;
    const startedMs = performance.now();
    await expect(queue.heartbeat(claimed, LEASE_MS)).rejects.toHaveProperty(
      'cause.code',
      LOCK_NOT_AVAILABLE,
    );
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
    expect(await jobRow(db, id)).toEqual(before);
  } finally {
    held.release();
    await held.done;
  }
});
