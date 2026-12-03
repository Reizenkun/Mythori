import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { createQueue } from '../store/queue.ts';
import type { AttemptUsage, FailOptions, JobFilter, JobWrite, Queue } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from './queue-database.ts';

const START_MS = 1_000_000;
// How long an attempt works on its job before it completes it.
const WORK_MS = 500;
const EVERY_JOB: JobFilter = {};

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
  const usage: Required<AttemptUsage> = {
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
  expect(await queue.complete(claimed, noWrite, usage)).toBe('done');
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
    status: 'ok',
    endedAt: new Date(clock),
    ...usage,
  });
  expect((await jobRow(db, id)).costUsd).toBe(usage.costUsd);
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

test('a failed attempt can requeue the job', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const first = await claimOne(queue);
  expect(await queue.fail(first, 'transient', { retry: true })).toBe(true);
  const second = await claimOne(queue);
  expect(second.job.attempts).toBe(2);
});

test('putting back a job finished meanwhile changes nothing', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  expect(await queue.complete(claimed, noWrite, { modelId: 'm', costUsd: 0.5 })).toBe('done');
  const lateFailure = { retry: true, usage: { costUsd: 0.5 } };
  expect(await queue.fail(claimed, 'aborted', lateFailure)).toBe(false);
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
    expect(await queue.fail(claimed, 'transient', { retry: true })).toBe(true);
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
  expect(await queue.fail(claimed, 'internal', failure)).toBe(true);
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
    expect(await queue.fail(claimed, 'provider.timeout', failure)).toBe(true);
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
      status: 'error',
      errorClass: 'provider.timeout',
      ...failure.usage,
    });
  }
  expect(await jobRow(db, id)).toMatchObject({ status: 'failed', attempts: 3, costUsd: 0.875 });
});
