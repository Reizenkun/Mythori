import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { createQueue } from '../../store/queue.ts';
import type { Claimed, JobFilter, JobWrite, Queue } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  openQueueDatabase,
} from '../queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
const EVERY_JOB: JobFilter = {};
const ENDED_BY_TEST = 'ended by the test';
// The deaths of earlier workers the dead worker's job is given by hand: the returns that count
// them are the lead's, and their tests hold them.
const EARLIER_DEATHS = 2;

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
}, TEST_ROWS_TIMEOUT_MS);

const noWrite: JobWrite = async () => {};

/**
 * A job whose worker died at its second attempt, after the first failed: running on a short lease,
 * with the first attempt's error and the second's checkpoint.
 */
async function deadWorkersJob(): Promise<Claimed> {
  await queue.enqueue(database.job('translate', 's', { basis: { facts: 'v1' } }));
  const first = await claimOne(queue, 'w1');
  expect(await queue.fail(first, 'transient', { retry: true })).toBe('queued');
  const dead = await queue.claim('w2', EVERY_JOB, SHORT_LEASE_MS);
  if (dead === null) {
    throw new Error('w2 took no job');
  }
  expect(await queue.checkpoint(dead, { line: 3 }, noWrite)).toBe(true);
  return dead;
}

describe('claim of a dead worker’s job', () => {
  test('starts over a job asked to run again, from the basis that request gave', async () => {
    const dead = await deadWorkersJob();
    await queue.requeue(database.job('translate', 's', { basis: { facts: 'v2' } }));
    expect((await jobRow(db, dead.job.id)).runAgain).toBe(true);
    await db.update(jobs).set({ workerDeaths: EARLIER_DEATHS }).where(eq(jobs.id, dead.job.id));
    clock += SHORT_LEASE_MS + 1;
    const taken = await claimOne(queue, 'w3');
    const startedOver = {
      id: dead.job.id,
      status: 'running',
      attemptId: taken.attemptId,
      attempts: 1,
      basis: { facts: 'v2' },
      checkpoint: null,
      errorClass: null,
      runAgain: false,
      runAgainBasis: null,
      workerDeaths: 0,
    };
    expect(taken.job).toMatchObject(startedOver);
    expect(await jobRow(db, dead.job.id)).toMatchObject(startedOver);
  });

  test('a job asked to run again keeps nothing of how it ended', async () => {
    const dead = await deadWorkersJob();
    await queue.requeue(database.job('translate', 's', { basis: { facts: 'v2' } }));
    // No way of the queue leaves an end on a running row: it is written here, so that the claim
    // is seen to clear every column of how a job ended.
    const ended = { closedReason: ENDED_BY_TEST, finishedAt: new Date(clock) };
    await db.update(jobs).set(ended).where(eq(jobs.id, dead.job.id));
    expect(await jobRow(db, dead.job.id)).toMatchObject(ended);
    clock += SHORT_LEASE_MS + 1;
    const taken = await claimOne(queue, 'w3');
    const notEnded = { closedReason: null, finishedAt: null };
    expect(taken.job).toMatchObject(notEnded);
    expect(await jobRow(db, dead.job.id)).toMatchObject(notEnded);
  });

  test('counts one more attempt of a job not asked to run again, keeping where it stood', async () => {
    const dead = await deadWorkersJob();
    await db.update(jobs).set({ workerDeaths: EARLIER_DEATHS }).where(eq(jobs.id, dead.job.id));
    const before = await jobRow(db, dead.job.id);
    expect(before).toMatchObject({
      attempts: 2,
      errorClass: 'transient',
      checkpoint: { line: 3 },
      workerDeaths: EARLIER_DEATHS,
    });
    clock += SHORT_LEASE_MS + 1;
    const taken = await claimOne(queue, 'w3');
    const goneOn = {
      id: dead.job.id,
      status: 'running',
      attemptId: taken.attemptId,
      attempts: before.attempts + 1,
      basis: before.basis,
      checkpoint: before.checkpoint,
      errorClass: before.errorClass,
      runAgain: false,
      // A claim counts no death: the return does.
      workerDeaths: before.workerDeaths,
    };
    expect(taken.job).toMatchObject(goneOn);
    expect(await jobRow(db, dead.job.id)).toMatchObject(goneOn);
  });
});
