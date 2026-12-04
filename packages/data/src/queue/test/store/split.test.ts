import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs, runs, users } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { LOCK_WAIT_LIMIT_MS } from '../../store/ownership.ts';
import { createQueue } from '../../store/queue.ts';
import { SPLIT_REASON } from '../../tools/split-reason.ts';
import { StaleBasisError } from '../../tools/stale-basis.ts';
import type {
  AttemptUsage,
  Claimed,
  HalfScopes,
  JobBasis,
  JobFilter,
  JobWrite,
  NewJob,
  Queue,
} from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
} from '../queue-database.ts';

const START_MS = 1_000_000;
// How long an attempt works on its job before it splits it.
const WORK_MS = 500;
const EVERY_JOB: JobFilter = {};
// Longer than the queue's wait for a row, so that the wait's own limit ends it first.
const HELD_TEST_TIMEOUT_MS = 15_000;
// The versions the job to split is made from, and the ones a later requeue gives.
const BASIS: JobBasis = { card: '1' };
const CHANGED_BASIS: JobBasis = { card: '2' };
// The job to split has the scope 's'.
const HALVES: HalfScopes = ['s-1', 's-2'];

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

/** The job of the scope 's', made from BASIS, taken by an attempt: no other job may wait before it. */
async function claimedWhole(more: Partial<NewJob> = {}): Promise<Claimed> {
  await queue.enqueue(database.job('translate', 's', { basis: BASIS, ...more }));
  return await claimOne(queue);
}

/** The halves' ids of a split whose attempt owns its job: a lost job is an error. */
async function splitOwned(
  claimed: Claimed,
  scopes: HalfScopes = HALVES,
  usage?: AttemptUsage,
): Promise<[number, number]> {
  const ids = await queue.split(claimed, scopes, usage);
  if (ids === null) {
    throw new Error(`the split found job ${claimed.job.id} lost`);
  }
  return ids;
}

/** A run of the test database's workspace, started by its one user: the run's id. */
async function startedRun(): Promise<number> {
  const [user] = await db.select({ id: users.id }).from(users);
  if (user === undefined) {
    throw new Error('the test database has no user');
  }
  const [run] = await db
    .insert(runs)
    .values({ workspaceId: database.workspaceId, state: 'running', startedBy: user.id })
    .returning({ id: runs.id });
  if (run === undefined) {
    throw new Error('the run was not inserted');
  }
  return run.id;
}

test('a split closes the job and queues its halves', async () => {
  const projectId = randomUUIDv7();
  const whole = await claimedWhole({ projectId, priority: 7 });
  clock += WORK_MS;
  const [first, second] = await splitOwned(whole);
  expect(await jobRow(db, whole.job.id)).toMatchObject({
    status: 'superseded',
    closedReason: SPLIT_REASON,
    finishedAt: new Date(clock),
    leaseUntil: null,
  });
  const half = {
    status: 'queued',
    parentId: whole.job.id,
    kind: 'translate',
    projectId,
    priority: 7,
    basis: BASIS,
    attempts: 0,
    costUsd: 0,
  };
  expect(await jobRow(db, first)).toMatchObject({ ...half, scope: HALVES[0] });
  expect(await jobRow(db, second)).toMatchObject({ ...half, scope: HALVES[1] });
});

test('the halves are done and the job split stays closed', async () => {
  const whole = await claimedWhole();
  await splitOwned(whole);
  const first = await claimOne(queue, 'w1');
  const second = await claimOne(queue, 'w2');
  expect(await queue.complete(first, noWrite)).toBe('done');
  expect(await queue.complete(second, noWrite)).toBe('done');
  const counted = await queue.counts(EVERY_JOB);
  expect(counted).toMatchObject({ superseded: 1, done: 2, queued: 0, running: 0 });
});

test('the splitting attempt keeps what it spent', async () => {
  const whole = await claimedWhole();
  clock += WORK_MS;
  const usage: AttemptUsage = { modelId: 'm', inputTokens: 900, outputTokens: 40, costUsd: 0.25 };
  await splitOwned(whole, HALVES, usage);
  expect(await attemptOf(db, whole.attemptId)).toMatchObject({
    status: 'ok',
    endedAt: new Date(clock),
    ...usage,
  });
  expect((await jobRow(db, whole.job.id)).costUsd).toBe(0.25);
});

test('the halves belong to the run of the job split', async () => {
  const runId = await startedRun();
  const whole = await claimedWhole();
  await db.update(jobs).set({ runId }).where(eq(jobs.id, whole.job.id));
  const [first, second] = await splitOwned(whole);
  expect((await jobRow(db, first)).runId).toBe(runId);
  expect((await jobRow(db, second)).runId).toBe(runId);
});

test('an attempt that lost the job splits nothing and keeps what it spent', async () => {
  const whole = await claimedWhole();
  await queue.cancel(whole.job.id);
  const usage: AttemptUsage = { modelId: 'm', costUsd: 0.25 };
  expect(await queue.split(whole, HALVES, usage)).toBeNull();
  expect(await db.$count(jobs)).toBe(1);
  expect(await attemptOf(db, whole.attemptId)).toMatchObject({ status: 'discarded', ...usage });
  expect(await jobRow(db, whole.job.id)).toMatchObject({ status: 'cancelled', costUsd: 0.25 });
});

test('a half with the job’s own scope, or two equal halves, are refused', async () => {
  const whole = await claimedWhole();
  const undivided: HalfScopes[] = [
    ['s', 's-2'],
    ['s-1', 's'],
    ['s-1', 's-1'],
  ];
  for (const scopes of undivided) {
    await expect(queue.split(whole, scopes)).rejects.toThrow(`job ${whole.job.id} `);
  }
  expect((await jobRow(db, whole.job.id)).status).toBe('running');
  expect((await attemptOf(db, whole.attemptId)).status).toBe('running');
  expect(await db.$count(jobs)).toBe(1);
});

test('a half whose key has a done job queues that job again', async () => {
  const doneId = await queue.enqueue(database.job('translate', HALVES[0]));
  const done = await claimOne(queue);
  expect(await queue.complete(done, noWrite)).toBe('done');
  const whole = await claimedWhole();
  const [first] = await splitOwned(whole);
  expect(first).toBe(doneId);
  expect(await jobRow(db, doneId)).toMatchObject({
    status: 'queued',
    basis: BASIS,
    attempts: 0,
    parentId: null,
  });
});

test('a half whose key has a queued or a running job acts on it as a requeue', async () => {
  const runningId = await queue.enqueue(database.job('translate', HALVES[1]));
  const running = await claimOne(queue, 'w1');
  const whole = await claimedWhole();
  const queuedId = await queue.enqueue(
    database.job('translate', HALVES[0], { basis: { card: '0' } }),
  );
  expect(await splitOwned(whole)).toEqual([queuedId, runningId]);
  expect(await jobRow(db, queuedId)).toMatchObject({ status: 'queued', basis: BASIS, attempts: 0 });
  expect(await jobRow(db, runningId)).toMatchObject({
    status: 'running',
    attemptId: running.attemptId,
    runAgain: true,
    runAgainBasis: BASIS,
  });
});

test('a half whose key has only a superseded job is a new job', async () => {
  const staleId = await queue.enqueue(database.job('translate', HALVES[0]));
  const stale = await claimOne(queue);
  const staleWrite: JobWrite = async () => {
    throw new StaleBasisError('card 1 is now 2');
  };
  expect(await queue.complete(stale, staleWrite)).toBe('stale');
  const whole = await claimedWhole();
  const [first] = await splitOwned(whole);
  expect(first).not.toBe(staleId);
  expect((await jobRow(db, staleId)).status).toBe('superseded');
  expect(await jobRow(db, first)).toMatchObject({ status: 'queued', parentId: whole.job.id });
});

test('a job asked to run again while it ran is split, its halves from the basis asked', async () => {
  await queue.enqueue(database.job('translate', 'a', { basis: BASIS }));
  await queue.enqueue(database.job('translate', 'b', { basis: BASIS }));
  const withBasis = await claimOne(queue, 'w1');
  const withoutBasis = await claimOne(queue, 'w2');
  await queue.requeue(database.job('translate', 'a', { basis: CHANGED_BASIS }));
  await queue.requeue(database.job('translate', 'b'));
  for (const id of await splitOwned(withBasis, ['a-1', 'a-2'])) {
    expect((await jobRow(db, id)).basis).toEqual(CHANGED_BASIS);
  }
  for (const id of await splitOwned(withoutBasis, ['b-1', 'b-2'])) {
    expect((await jobRow(db, id)).basis).toBeNull();
  }
  for (const parent of [withBasis, withoutBasis]) {
    expect(await jobRow(db, parent.job.id)).toMatchObject({
      status: 'superseded',
      runAgain: false,
      runAgainBasis: null,
    });
  }
});

test('a half split again names that half as its halves’ parent', async () => {
  const whole = await claimedWhole();
  const [first] = await splitOwned(whole);
  const half = await claimOne(queue);
  expect(half.job.id).toBe(first);
  for (const id of await splitOwned(half, ['s-1-1', 's-1-2'])) {
    expect((await jobRow(db, id)).parentId).toBe(first);
  }
});

test('a half whose scope holds a null character is refused before anything is written', async () => {
  const whole = await claimedWhole();
  // The database cannot keep a null character in a text.
  await expect(queue.split(whole, ['s-1', 's-\u0000'])).rejects.toThrow('cannot split into');
  expect((await jobRow(db, whole.job.id)).status).toBe('running');
  expect((await attemptOf(db, whole.attemptId)).status).toBe('running');
  expect(await db.$count(jobs)).toBe(1);
});

test('halves that differ only in lone surrogates are refused before anything is written', async () => {
  const whole = await claimedWhole();
  // The driver writes each lone surrogate as the same replacement character: the two halves would
  // reach the database as one key.
  await expect(queue.split(whole, ['x\uD800', 'x\uDC00'])).rejects.toThrow('cannot split into');
  expect((await jobRow(db, whole.job.id)).status).toBe('running');
  expect((await attemptOf(db, whole.attemptId)).status).toBe('running');
  expect(await db.$count(jobs)).toBe(1);
});

test('a split queues the halves given at its call, whatever becomes of the array after', async () => {
  const whole = await claimedWhole();
  const scopes: [string, string] = ['s-1', 's-2'];
  const split = queue.split(whole, scopes);
  // The caller changes its array while the split waits: to the job's own scope.
  scopes[1] = 's';
  const ids = await split;
  if (ids === null) {
    throw new Error(`the split found job ${whole.job.id} lost`);
  }
  expect((await jobRow(db, ids[0])).scope).toBe('s-1');
  expect((await jobRow(db, ids[1])).scope).toBe('s-2');
});

test('a split that fails at its second half leaves nothing', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const whole = await claimedWhole();
  const standingId = await queue.enqueue(database.job('translate', HALVES[1]));
  // The first half is written; the second waits for the row of its key's standing job, which
  // another transaction holds, until the queue's limit on the wait ends it.
  const held = heldRow(db, standingId);
  try {
    await held.locked;
    await expect(queue.split(whole, HALVES)).rejects.toHaveProperty(
      'cause.code',
      LOCK_NOT_AVAILABLE,
    );
  } finally {
    held.release();
    await held.done;
  }
  expect((await jobRow(db, whole.job.id)).status).toBe('running');
  expect((await attemptOf(db, whole.attemptId)).status).toBe('running');
  expect(await db.$count(jobs, eq(jobs.scope, HALVES[0]))).toBe(0);
});

test('a split that waits for a row another transaction holds gives up after five seconds', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const whole = await claimedWhole();
  const before = await jobRow(db, whole.job.id);
  const held = heldRow(db, whole.job.id);
  try {
    await held.locked;
    const startedMs = performance.now();
    await expect(queue.split(whole, HALVES)).rejects.toHaveProperty(
      'cause.code',
      LOCK_NOT_AVAILABLE,
    );
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
    expect(await jobRow(db, whole.job.id)).toEqual(before);
  } finally {
    held.release();
    await held.done;
  }
});
