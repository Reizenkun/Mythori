import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { createQueue } from '../store/queue.ts';
import type { AttemptUsage, JobFilter, JobWrite, Queue } from '../types/queue.ts';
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

test('a write that throws rolls the job back', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const claimed = await claimOne(queue);
  const failingWrite: JobWrite = async (transaction) => {
    await insertOtherJob(transaction);
    throw new Error('disk full');
  };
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
