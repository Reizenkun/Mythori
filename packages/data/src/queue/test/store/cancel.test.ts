import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { LOCK_WAIT_LIMIT_MS } from '../../store/ownership.ts';
import { createQueue } from '../../store/queue.ts';
import type { JobFilter, Queue } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LEASE_MS,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
} from '../queue-database.ts';

const NOW_MS = 1_000_000;
const EVERY_JOB: JobFilter = {};
// Longer than the queue's wait for a row, so that the wait's own limit ends it first.
const HELD_TEST_TIMEOUT_MS = 15_000;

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

test('a cancel that waits for a row another transaction holds gives up after five seconds', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const id = await queue.enqueue(database.job('translate', 's'));
  const before = await jobRow(db, id);
  const held = heldRow(db, id);
  try {
    await held.locked;
    const startedMs = performance.now();
    await expect(queue.cancel(id)).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
    expect(await jobRow(db, id)).toEqual(before);
  } finally {
    held.release();
    await held.done;
  }
});
