import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { standingJob } from '../../store/enqueue.ts';
import { createQueue } from '../../store/queue.ts';
import { MAX_WORKER_DEATHS } from '../../tools/dispatcher/run-job.ts';
import type { Job, JobStatus, Queue } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
  planOf,
  untilLockWait,
} from '../queue-database.ts';

const NOW_MS = 1_000_000;
const CLOSED_STATUSES = ['done', 'failed', 'cancelled'] as const;
const ENQUEUES_AT_ONCE = 8;
// Longer than the wait for a lock, so that a wait that never comes fails with its own reason.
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

async function setJob(id: number, status: JobStatus, more: Partial<Job> = {}): Promise<void> {
  await db
    .update(jobs)
    .set({ status, ...more })
    .where(eq(jobs.id, id));
}

/** A job row inserted by another connection and left uncommitted until released. */
function heldJob(values: typeof jobs.$inferInsert): {
  id: Promise<number>;
  release: () => void;
  done: Promise<void>;
} {
  const inserted = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const done = db.transaction(async (transaction) => {
    const [row] = await transaction.insert(jobs).values(values).returning({ id: jobs.id });
    if (row === undefined) {
      throw new Error('the held job was not inserted');
    }
    inserted.resolve(row.id);
    await released.promise;
  });
  // A failed insert ends the wait for the id with its own error, not with the test's timeout.
  done.catch((error: unknown) => inserted.reject(error));
  return { id: inserted.promise, release: () => released.resolve(), done };
}

describe('enqueue', () => {
  test('is idempotent per scope', async () => {
    const first = await queue.enqueue(database.job('translate', 'scene1:1-40'));
    const second = await queue.enqueue(database.job('translate', 'scene1:1-40'));
    expect(second).toBe(first);
    expect(await db.$count(jobs, eq(jobs.status, 'queued'))).toBe(1);
    expect((await jobRow(db, first)).createdAt).toEqual(new Date(NOW_MS));
  });

  test('jobs with no project and the same key are one; a project makes another', async () => {
    const withoutProject = await queue.enqueue(database.job('translate', 's'));
    const again = await queue.enqueue(database.job('translate', 's', { projectId: null }));
    const projectId = randomUUIDv7();
    const withProject = await queue.enqueue(database.job('translate', 's', { projectId }));
    expect(again).toBe(withoutProject);
    expect(withProject).not.toBe(withoutProject);
    expect(await db.$count(jobs)).toBe(2);
  });

  test('the same key in another workspace is another job', async () => {
    const own = await queue.enqueue(database.job('translate', 's'));
    const workspaceId = database.otherWorkspaceId;
    const other = await queue.enqueue(database.job('translate', 's', { workspaceId }));
    expect(other).not.toBe(own);
    expect(await db.$count(jobs)).toBe(2);
  });

  test.each(CLOSED_STATUSES)('over a %s job adds nothing and gives its id', async (status) => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await setJob(id, status);
    expect(await queue.enqueue(database.job('translate', 's'))).toBe(id);
    expect(await db.$count(jobs)).toBe(1);
    expect((await jobRow(db, id)).status).toBe(status);
  });

  test('over a superseded job adds a new one', async () => {
    const old = await queue.enqueue(database.job('translate', 's'));
    await setJob(old, 'superseded');
    const id = await queue.enqueue(database.job('translate', 's'));
    expect(id).not.toBe(old);
    expect((await jobRow(db, id)).status).toBe('queued');
  });

  test('eight at once of one new scope make one job, and all give its id', async () => {
    const enqueues = Array.from({ length: ENQUEUES_AT_ONCE }, () =>
      queue.enqueue(database.job('translate', 's')),
    );
    const ids = await Promise.all(enqueues);
    expect(new Set(ids).size).toBe(1);
    expect(await db.$count(jobs)).toBe(1);
  });
});

describe('requeue', () => {
  test.each(CLOSED_STATUSES)(
    'queues a %s job again from its start, with its cost and the basis given',
    async (status) => {
      const first = database.job('translate', 's', { priority: 50, basis: { card: '1' } });
      const id = await queue.enqueue(first);
      const attemptId = randomUUIDv7();
      await setJob(id, status, {
        attempts: 3,
        errorClass: 'provider.timeout',
        finishedAt: new Date(NOW_MS),
        costUsd: 0.5,
        checkpoint: { read: 300 },
        attemptId,
        runAgain: true,
        runAgainBasis: { card: '0' },
        closedReason: 'a reason',
      });
      expect(await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }))).toBe(
        id,
      );
      expect(await jobRow(db, id)).toMatchObject({
        status: 'queued',
        attempts: 0,
        errorClass: null,
        finishedAt: null,
        basis: { card: '2' },
        checkpoint: null,
        costUsd: 0.5,
        priority: 50,
        attemptId,
        runAgain: false,
        runAgainBasis: null,
        closedReason: null,
      });
      expect(await db.$count(jobs)).toBe(1);
    },
  );

  test('restarts a queued job with the basis given', async () => {
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    await setJob(id, 'queued', {
      attempts: 2,
      errorClass: 'provider.timeout',
      checkpoint: { read: 300 },
    });
    expect(await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }))).toBe(id);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      errorClass: null,
      checkpoint: null,
      basis: { card: '2' },
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  test('restarts a job failed for the deaths of its worker with none counted', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await setJob(id, 'failed', { workerDeaths: MAX_WORKER_DEATHS, errorClass: 'worker_died' });
    expect(await queue.requeue(database.job('translate', 's'))).toBe(id);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      workerDeaths: 0,
      errorClass: null,
    });
  });

  test('a job asked for again while it runs is marked', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await queue.claim('w', {}, LEASE_MS);
    expect(await queue.requeue(database.job('translate', 's'))).toBe(id);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'running',
      runAgain: true,
      runAgainBasis: null,
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  test('the basis given is kept for the run that follows, and the run at work is untouched', async () => {
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    await queue.claim('w', {}, LEASE_MS);
    const before = await jobRow(db, id);
    await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
    expect(await jobRow(db, id)).toEqual({
      ...before,
      runAgain: true,
      runAgainBasis: { card: '2' },
    });
  });

  test('a later requeue replaces the kept basis', async () => {
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    await queue.claim('w', {}, LEASE_MS);
    await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
    await queue.requeue(database.job('translate', 's', { basis: { card: '3' } }));
    expect(await jobRow(db, id)).toMatchObject({ runAgain: true, runAgainBasis: { card: '3' } });
    await queue.requeue(database.job('translate', 's'));
    expect(await jobRow(db, id)).toMatchObject({ runAgain: true, runAgainBasis: null });
  });

  test('a job whose worker died is marked too', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await queue.claim('w1', {}, LEASE_MS);
    const later = createQueue(db, () => NOW_MS + LEASE_MS + 1);
    await later.requeue(database.job('translate', 's', { basis: { card: '2' } }));
    // The mark is the requeue's. A claim that takes the job then starts it over from the mark's
    // basis: that is the claim's, and its tests hold it.
    expect(await jobRow(db, id)).toMatchObject({
      status: 'running',
      runAgain: true,
      runAgainBasis: { card: '2' },
    });
  });

  test('a job asked for again, cancelled and requeued waits for one run', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    await queue.claim('w', {}, LEASE_MS);
    await queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
    await queue.cancel(id);
    expect(await queue.requeue(database.job('translate', 's', { basis: { card: '3' } }))).toBe(id);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      basis: { card: '3' },
      runAgain: false,
      runAgainBasis: null,
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  test('adds a job when the scope has none', async () => {
    const id = await queue.requeue(database.job('translate', 's', { basis: { card: '1' } }));
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      basis: { card: '1' },
      createdAt: new Date(NOW_MS),
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  test('over a superseded job adds a new one and leaves the old', async () => {
    const old = await queue.enqueue(database.job('translate', 's'));
    await setJob(old, 'superseded');
    const id = await queue.requeue(database.job('translate', 's'));
    expect(id).not.toBe(old);
    expect((await jobRow(db, old)).status).toBe('superseded');
    expect((await jobRow(db, id)).status).toBe('queued');
  });

  test('a requeue that meets an enqueue of the same new key restarts that job with its own basis', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const held = heldJob({
      workspaceId: database.workspaceId,
      kind: 'translate',
      scope: 's',
      status: 'queued',
      basis: { card: '1' },
    });
    try {
      const heldId = await held.id;
      const requeued = queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
      await untilLockWait(db);
      held.release();
      await held.done;
      expect(await requeued).toBe(heldId);
      expect(await jobRow(db, heldId)).toMatchObject({
        status: 'queued',
        attempts: 0,
        basis: { card: '2' },
      });
      expect(await db.$count(jobs)).toBe(1);
    } finally {
      held.release();
    }
  });

  test('a requeue that meets an enqueue of the same new key marks that job when a worker took it meanwhile', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const held = heldJob({
      workspaceId: database.workspaceId,
      kind: 'translate',
      scope: 's',
      status: 'running',
      attemptId: randomUUIDv7(),
      leaseUntil: new Date(NOW_MS + LEASE_MS),
      attempts: 1,
    });
    try {
      const heldId = await held.id;
      const requeued = queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
      await untilLockWait(db);
      held.release();
      await held.done;
      expect(await requeued).toBe(heldId);
      expect(await jobRow(db, heldId)).toMatchObject({
        status: 'running',
        runAgain: true,
        runAgainBasis: { card: '2' },
        basis: null,
      });
    } finally {
      held.release();
    }
  });
});

// Each enqueue of a planning pass looks first. Measured with 50,000 jobs, a pass of 1,000
// enqueues took about 3.1 s when each look read the whole table, 0.15 s through the index.
test('the look for a key’s standing job goes through the unique index', async () => {
  const plan = await planOf(db, standingJob(db, database.job('translate', 's')));
  expect(plan).toContainEqual({ node: 'Index Scan', index: 'jobs_standing_scope' });
  expect(plan.map((step) => step.node)).not.toContain('Seq Scan');
});
