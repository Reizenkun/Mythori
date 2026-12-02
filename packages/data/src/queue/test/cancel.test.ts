import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { createQueue } from '../store/queue.ts';
import type { JobFilter, Queue } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from './queue-database.ts';

const NOW_MS = 1_000_000;
const EVERY_JOB: JobFilter = {};

let database: QueueDatabase;
let db: Database;
let queue: Queue;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  queue = createQueue(db, () => NOW_MS);
});

test('cancels a queued job, and no claim takes it', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  await queue.cancel(id);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'cancelled',
    attemptId: null,
    leaseUntil: null,
  });
  expect(await queue.claim('w', EVERY_JOB, LEASE_MS)).toBeNull();
});

test('cancel takes ownership away from a running attempt', async () => {
  await queue.enqueue(database.job('translate', 's'));
  const running = await queue.claim('w1', EVERY_JOB, LEASE_MS);
  if (running === null) {
    throw new Error('the job was not taken');
  }
  await queue.cancel(running.job.id);
  expect(await queue.heartbeat(running, LEASE_MS)).toBe(false);
  expect(await jobRow(db, running.job.id)).toMatchObject({
    status: 'cancelled',
    attemptId: null,
    leaseUntil: null,
  });
});

test('a cancelled running job’s attempt is discarded at the cancel’s time', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  await queue.claim('w', EVERY_JOB, LEASE_MS);
  const cancelMs = NOW_MS + 500;
  await createQueue(db, () => cancelMs).cancel(id);
  expect(await attemptRows(db)).toMatchObject([
    { status: 'discarded', endedAt: new Date(cancelMs) },
  ]);
});

test('a cancel leaves another job’s attempt running', async () => {
  const cancelledId = await queue.enqueue(database.job('translate', 'a'));
  const keptId = await queue.enqueue(database.job('translate', 'b'));
  await queue.claim('w1', EVERY_JOB, LEASE_MS);
  await queue.claim('w2', EVERY_JOB, LEASE_MS);
  await queue.cancel(cancelledId);
  const attempts = await attemptRows(db);
  const keptAttempts = attempts.filter((attempt) => attempt.jobId === keptId);
  expect(keptAttempts).toMatchObject([{ status: 'running', endedAt: null }]);
});

test('a cancelled job is no longer asked to run again', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  await queue.claim('w', EVERY_JOB, LEASE_MS);
  await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
  expect((await jobRow(db, id)).runAgain).toBe(true);
  await queue.cancel(id);
  expect(await jobRow(db, id)).toMatchObject({
    status: 'cancelled',
    runAgain: false,
    runAgainBasis: null,
  });
});

test('a done job stays as it is', async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  await db
    .update(jobs)
    .set({ status: 'done', attemptId: randomUUIDv7(), finishedAt: new Date(NOW_MS) })
    .where(eq(jobs.id, id));
  const before = await jobRow(db, id);
  await queue.cancel(id);
  expect(await jobRow(db, id)).toEqual(before);
});
