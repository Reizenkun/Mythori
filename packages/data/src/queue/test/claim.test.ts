import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { createQueue } from '../store/queue.ts';
import type { Claimed, JobFilter, Queue } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from './queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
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

/** A claim the test counts on: no job taken is an error. */
async function claimOne(
  worker: string,
  filter: JobFilter = EVERY_JOB,
  leaseMs = LEASE_MS,
): Promise<Claimed> {
  const claimed = await queue.claim(worker, filter, leaseMs);
  if (claimed === null) {
    throw new Error(`${worker} took no job`);
  }
  return claimed;
}

describe('claim', () => {
  test('two workers never claim the same job', async () => {
    await queue.enqueue(database.job('translate', 'only'));
    const first = await claimOne('w1');
    const second = await queue.claim('w2', EVERY_JOB, LEASE_MS);
    expect(first.job).toMatchObject({
      scope: 'only',
      status: 'running',
      attemptId: first.attemptId,
      leaseUntil: new Date(START_MS + LEASE_MS),
      attempts: 1,
    });
    expect(second).toBeNull();
  });

  test('claims follow priority, then insertion order', async () => {
    await queue.enqueue(database.job('translate', 'late', { priority: 200 }));
    await queue.enqueue(database.job('analyze', 'early', { priority: 10 }));
    await queue.enqueue(database.job('translate', 'middle'));
    const first = await claimOne('w');
    const second = await claimOne('w');
    const third = await claimOne('w');
    expect([first.job.scope, second.job.scope, third.job.scope]).toEqual([
      'early',
      'middle',
      'late',
    ]);
  });

  test('a dead worker loses the job when its lease expires', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const dead = await claimOne('w1', EVERY_JOB, SHORT_LEASE_MS);
    expect(await queue.claim('w2', EVERY_JOB, LEASE_MS)).toBeNull();
    clock += SHORT_LEASE_MS + 1;
    const alive = await claimOne('w2');
    expect(alive.job.id).toBe(dead.job.id);
    expect(alive.job.attempts).toBe(2);
  });

  test('a job taken back from a dead worker ends that worker’s attempt', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const dead = await claimOne('w1', EVERY_JOB, SHORT_LEASE_MS);
    clock += SHORT_LEASE_MS + 1;
    const alive = await claimOne('w2');
    expect(await attemptRows(db)).toMatchObject([
      { attemptId: dead.attemptId, status: 'discarded', endedAt: new Date(clock) },
      { attemptId: alive.attemptId, status: 'running', endedAt: null },
    ]);
  });

  test('an empty queue gives null', async () => {
    expect(await queue.claim('w', EVERY_JOB, LEASE_MS)).toBeNull();
  });

  test('takes only the kinds named, and any kind when the list is empty', async () => {
    await queue.enqueue(database.job('translate', 'a'));
    await queue.enqueue(database.job('analyze', 'b'));
    const analysis = await claimOne('w', { kinds: ['analyze'] });
    expect(analysis.job.scope).toBe('b');
    expect(await queue.claim('w', { kinds: ['analyze'] }, LEASE_MS)).toBeNull();
    const any = await claimOne('w', { kinds: [] });
    expect(any.job.scope).toBe('a');
  });

  test('takes only the workspace named', async () => {
    await queue.enqueue(database.job('translate', 'own'));
    const workspaceId = database.otherWorkspaceId;
    await queue.enqueue(database.job('translate', 'other', { workspaceId }));
    const taken = await claimOne('w', { workspaceId });
    expect(taken.job.scope).toBe('other');
    expect(await queue.claim('w', { workspaceId }, LEASE_MS)).toBeNull();
  });

  test('takes only the project named', async () => {
    await queue.enqueue(database.job('translate', 'no project'));
    const projectId = randomUUIDv7();
    await queue.enqueue(database.job('translate', 'project', { projectId }));
    const taken = await claimOne('w', { projectId });
    expect(taken.job.scope).toBe('project');
    expect(await queue.claim('w', { projectId }, LEASE_MS)).toBeNull();
  });

  test('a running job whose attempt has no row waits for its lease, then is taken', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await db
      .update(jobs)
      .set({
        status: 'running',
        attemptId: randomUUIDv7(),
        leaseUntil: new Date(clock + LEASE_MS),
        attempts: 1,
      })
      .where(eq(jobs.id, id));
    expect(await queue.claim('w', EVERY_JOB, LEASE_MS)).toBeNull();
    clock += LEASE_MS + 1;
    const taken = await claimOne('w');
    expect(taken.job).toMatchObject({ id, attempts: 2, attemptId: taken.attemptId });
    expect(await attemptRows(db)).toMatchObject([
      { attemptId: taken.attemptId, status: 'running' },
    ]);
  });
});

describe('heartbeat', () => {
  test('moves the lease on: when the first lease ends, another claimer gets nothing', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const running = await claimOne('w1', EVERY_JOB, SHORT_LEASE_MS);
    clock += SHORT_LEASE_MS / 2;
    expect(await queue.heartbeat(running, SHORT_LEASE_MS)).toBe(true);
    const movedLease = new Date(clock + SHORT_LEASE_MS);
    clock = START_MS + SHORT_LEASE_MS + 1;
    expect(await queue.claim('w2', EVERY_JOB, LEASE_MS)).toBeNull();
    expect((await jobRow(db, running.job.id)).leaseUntil).toEqual(movedLease);
  });

  test('is false once another claimer took the job', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const dead = await claimOne('w1', EVERY_JOB, SHORT_LEASE_MS);
    clock += SHORT_LEASE_MS + 1;
    const alive = await claimOne('w2');
    expect(await queue.heartbeat(dead, SHORT_LEASE_MS)).toBe(false);
    expect((await jobRow(db, alive.job.id)).leaseUntil).toEqual(new Date(clock + LEASE_MS));
    expect(await queue.heartbeat(alive, LEASE_MS)).toBe(true);
  });
});
