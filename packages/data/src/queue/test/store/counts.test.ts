import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { createQueue } from '../../store/queue.ts';
import type { JobFilter, Queue } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from '../queue-database.ts';

const NOW_MS = 1_000_000;
const EVERY_JOB: JobFilter = {};
const NO_JOBS = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0, superseded: 0 };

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
}, TEST_ROWS_TIMEOUT_MS);

/** A queued job of its own scope, with the deaths of its worker in a row given. */
async function jobAfter(scope: string, workerDeaths: number): Promise<number> {
  const id = await queue.enqueue(database.job('translate', scope));
  await db.update(jobs).set({ workerDeaths }).where(eq(jobs.id, id));
  return id;
}

/** The jobs claims of the filter take one after the other, until one takes none. */
async function claimAll(filter: JobFilter): Promise<number[]> {
  const taken: number[] = [];
  let claimed = await queue.claim('w', filter, LEASE_MS);
  while (claimed !== null) {
    taken.push(claimed.job.id);
    claimed = await queue.claim('w', filter, LEASE_MS);
  }
  return taken;
}

test('an empty queue counts 0 at each of the six statuses', async () => {
  expect(await queue.counts(EVERY_JOB)).toEqual(NO_JOBS);
});

test('counts the jobs of the workspace named', async () => {
  await queue.enqueue(database.job('translate', 'a'));
  await queue.enqueue(database.job('translate', 'b'));
  await queue.claim('w', { workspaceId: database.workspaceId }, LEASE_MS);
  const workspaceId = database.otherWorkspaceId;
  await queue.enqueue(database.job('translate', 'a', { workspaceId }));
  expect(await queue.counts({ workspaceId: database.workspaceId })).toEqual({
    ...NO_JOBS,
    queued: 1,
    running: 1,
  });
  expect(await queue.counts({ workspaceId })).toEqual({ ...NO_JOBS, queued: 1 });
  expect(await queue.counts(EVERY_JOB)).toEqual({ ...NO_JOBS, queued: 2, running: 1 });
});

test('counts the jobs of the kinds named', async () => {
  await queue.enqueue(database.job('translate', 'a'));
  await queue.enqueue(database.job('translate', 'b'));
  await queue.enqueue(database.job('analyze', 'a'));
  expect(await queue.counts({ kinds: ['analyze'] })).toEqual({ ...NO_JOBS, queued: 1 });
  expect(await queue.counts({ kinds: ['translate', 'analyze'] })).toEqual({
    ...NO_JOBS,
    queued: 3,
  });
});

describe('anyActive', () => {
  test('is true for a queued job and for a running one', async () => {
    await queue.enqueue(database.job('translate', 'a'));
    expect(await queue.anyActive(EVERY_JOB)).toBe(true);
    await queue.claim('w', EVERY_JOB, LEASE_MS);
    expect(await queue.counts(EVERY_JOB)).toEqual({ ...NO_JOBS, running: 1 });
    expect(await queue.anyActive(EVERY_JOB)).toBe(true);
  });

  test('is false for an empty queue and for one with only ended jobs', async () => {
    expect(await queue.anyActive(EVERY_JOB)).toBe(false);
    for (const status of ['done', 'failed', 'cancelled', 'superseded'] as const) {
      const id = await queue.enqueue(database.job('translate', status));
      await db.update(jobs).set({ status }).where(eq(jobs.id, id));
    }
    expect(await queue.counts(EVERY_JOB)).toEqual({
      ...NO_JOBS,
      done: 1,
      failed: 1,
      cancelled: 1,
      superseded: 1,
    });
    expect(await queue.anyActive(EVERY_JOB)).toBe(false);
  });

  test('looks only in the workspace named', async () => {
    const workspaceId = database.otherWorkspaceId;
    await queue.enqueue(database.job('translate', 'a', { workspaceId }));
    expect(await queue.anyActive({ workspaceId: database.workspaceId })).toBe(false);
    expect(await queue.anyActive({ workspaceId })).toBe(true);
  });

  test('looks only at the kinds named, and at every kind when the list is empty', async () => {
    await queue.enqueue(database.job('translate', 'a'));
    expect(await queue.anyActive({ kinds: ['analyze'] })).toBe(false);
    expect(await queue.anyActive({ kinds: ['analyze', 'translate'] })).toBe(true);
    expect(await queue.anyActive({ kinds: [] })).toBe(true);
  });

  test('answers for the kinds given at the call, though the caller changes its list meanwhile', async () => {
    await queue.enqueue(database.job('translate', 'a'));
    const kinds = ['analyze'];
    const asking = queue.anyActive({ kinds });
    kinds.push('translate');
    expect(await asking).toBe(false);
  });
});

describe('jobs left out by id', () => {
  test('a claim takes the next job, and none when every job is left out', async () => {
    const oldest = await queue.enqueue(database.job('translate', 'a'));
    const next = await queue.enqueue(database.job('translate', 'b'));
    const taken = await queue.claim('w', { exceptIds: [oldest] }, LEASE_MS);
    expect(taken?.job.id).toBe(next);
    expect(await queue.claim('w', { exceptIds: [oldest, next] }, LEASE_MS)).toBeNull();
  });

  test('an empty list leaves none out', async () => {
    const oldest = await queue.enqueue(database.job('translate', 'a'));
    await queue.enqueue(database.job('translate', 'b'));
    expect((await queue.claim('w', { exceptIds: [] }, LEASE_MS))?.job.id).toBe(oldest);
  });

  test('counts and anyActive do not count them', async () => {
    const queued = await queue.enqueue(database.job('translate', 'a'));
    await queue.enqueue(database.job('translate', 'b'));
    const running = await queue.claim('w', { exceptIds: [queued] }, LEASE_MS);
    const both = [queued, running?.job.id ?? Number.NaN];
    expect(await queue.counts({ exceptIds: [queued] })).toEqual({ ...NO_JOBS, running: 1 });
    expect(await queue.counts({ exceptIds: both })).toEqual(NO_JOBS);
    expect(await queue.anyActive({ exceptIds: [queued] })).toBe(true);
    expect(await queue.anyActive({ exceptIds: both })).toBe(false);
  });

  test('anyActive answers for the ids given at the call, though the caller changes its list meanwhile', async () => {
    const id = await queue.enqueue(database.job('translate', 'a'));
    const exceptIds = [id];
    const asking = queue.anyActive({ exceptIds });
    exceptIds.pop();
    expect(await asking).toBe(false);
  });
});

describe('jobs by the deaths of their worker in a row', () => {
  test('a claim of at least two takes the jobs at 2, 3 and 5, and not the one at 1', async () => {
    const one = await jobAfter('one', 1);
    const named = [await jobAfter('two', 2), await jobAfter('three', 3), await jobAfter('five', 5)];
    expect(await claimAll({ minWorkerDeaths: 2 })).toEqual(named);
    expect((await jobRow(db, one)).status).toBe('queued');
  });

  test('a claim of fewer than two takes the jobs at 0 and 1, and leaves those at 2 and 3 waiting', async () => {
    const named = [await jobAfter('zero', 0), await jobAfter('one', 1)];
    const left = [await jobAfter('two', 2), await jobAfter('three', 3)];
    expect(await claimAll({ belowWorkerDeaths: 2 })).toEqual(named);
    for (const id of left) {
      expect((await jobRow(db, id)).status).toBe('queued');
    }
  });
});

describe('anyClaimable', () => {
  test('is true for a queued job, and leaves its row free for the claim', async () => {
    const id = await queue.enqueue(database.job('translate', 'a'));
    expect(await queue.anyClaimable(EVERY_JOB)).toBe(true);
    expect((await queue.claim('w', EVERY_JOB, LEASE_MS))?.job.id).toBe(id);
  });

  test('is false for a running job under a live lease, and true once its lease ran out', async () => {
    await queue.enqueue(database.job('translate', 'a'));
    await queue.claim('w', EVERY_JOB, LEASE_MS);
    expect(await queue.anyClaimable(EVERY_JOB)).toBe(false);
    const later = createQueue(db, () => NOW_MS + LEASE_MS + 1);
    expect(await later.anyClaimable(EVERY_JOB)).toBe(true);
  });

  test('is false for an empty queue and for a done job', async () => {
    expect(await queue.anyClaimable(EVERY_JOB)).toBe(false);
    const id = await queue.enqueue(database.job('translate', 'a'));
    await db.update(jobs).set({ status: 'done' }).where(eq(jobs.id, id));
    expect(await queue.anyClaimable(EVERY_JOB)).toBe(false);
  });

  test('is narrowed by the deaths of the worker and by the ids left out', async () => {
    const id = await jobAfter('a', 2);
    expect(await queue.anyClaimable({ minWorkerDeaths: 2 })).toBe(true);
    expect(await queue.anyClaimable({ minWorkerDeaths: 3 })).toBe(false);
    expect(await queue.anyClaimable({ belowWorkerDeaths: 3 })).toBe(true);
    expect(await queue.anyClaimable({ belowWorkerDeaths: 2 })).toBe(false);
    expect(await queue.anyClaimable({ minWorkerDeaths: 2, exceptIds: [id] })).toBe(false);
  });

  test('answers for the filter given at the call, though the caller changes it meanwhile', async () => {
    await jobAfter('a', 2);
    const filter: JobFilter = { minWorkerDeaths: 3 };
    const asking = queue.anyClaimable(filter);
    filter.minWorkerDeaths = 2;
    expect(await asking).toBe(false);
  });

  test.each(['update', 'key share'] as const)(
    'does not see a queued job whose row another transaction holds for %s, as the claim takes none',
    { timeout: HELD_TEST_TIMEOUT_MS },
    async (strength) => {
      const id = await queue.enqueue(database.job('translate', 'a'));
      const held = heldRow(db, id, { strength });
      try {
        await held.locked;
        expect(await queue.anyClaimable(EVERY_JOB)).toBe(false);
        expect(await queue.claim('w', EVERY_JOB, LEASE_MS)).toBeNull();
      } finally {
        held.release();
        await held.done;
      }
      expect(await queue.anyClaimable(EVERY_JOB)).toBe(true);
    },
  );

  test('sees another queued job past one whose row is held', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const older = await queue.enqueue(database.job('translate', 'a'));
    const newer = await queue.enqueue(database.job('translate', 'b'));
    const held = heldRow(db, older);
    try {
      await held.locked;
      expect(await queue.anyClaimable(EVERY_JOB)).toBe(true);
      // The older row is still held: the answer did not wait for it.
      expect(await queue.anyClaimable({ exceptIds: [newer] })).toBe(false);
    } finally {
      held.release();
      await held.done;
    }
  });
});
