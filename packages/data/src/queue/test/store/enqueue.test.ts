import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs } from '../../../database/index.ts';
import type { HeldLock } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  insertTestProject,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { standingJob } from '../../store/enqueue.ts';
import { createQueue } from '../../store/queue.ts';
import { MAX_WORKER_DEATHS } from '../../tools/dispatcher/run-job.ts';
import type { Job, JobStatus, Queue, RequeueEnd } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
  planOf,
} from '../queue-database.ts';

const NOW_MS = 1_000_000;
const CLOSED_STATUSES = ['done', 'failed', 'cancelled'] as const;
const ENQUEUES_AT_ONCE = 8;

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

async function setJob(id: number, status: JobStatus, more: Partial<Job> = {}): Promise<void> {
  await db
    .update(jobs)
    .set({ status, ...more })
    .where(eq(jobs.id, id));
}

/** A job row inserted by another connection and left uncommitted until released: gives its id. */
function heldJob(values: typeof jobs.$inferInsert): HeldLock<number> {
  return heldLock(db, async (transaction) => {
    const [row] = await transaction.insert(jobs).values(values).returning({ id: jobs.id });
    if (row === undefined) {
      throw new Error('the held job was not inserted');
    }
    return row.id;
  });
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
    const projectId = await insertTestProject(db, database);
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
    let requeued: Promise<number> | undefined;
    try {
      const heldId = await held.locked;
      requeued = queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
      await untilWaiting(held, requeued);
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
      await held.done;
      await requeued?.catch(() => undefined);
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
    let requeued: Promise<number> | undefined;
    try {
      const heldId = await held.locked;
      requeued = queue.requeue(database.job('translate', 's', { basis: { card: '2' } }));
      await untilWaiting(held, requeued);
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
      await held.done;
      await requeued?.catch(() => undefined);
    }
  });
});

describe('requeueUnlessActive', () => {
  test('adds a job when the scope has none', async () => {
    const asked = database.job('translate', 's', { basis: { card: '1' } });
    const end = await queue.requeueUnlessActive(asked);
    expect(end).toEqual({ kind: 'queued', id: expect.any(Number) });
    expect(await jobRow(db, end.id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      basis: { card: '1' },
      createdAt: new Date(NOW_MS),
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  test.each(CLOSED_STATUSES)('queues a %s job again just as requeue does', async (status) => {
    const closed = {
      attempts: 3,
      workerDeaths: 2,
      errorClass: 'refusal',
      closedReason: 'a reason',
    };
    const left = { ...closed, checkpoint: { read: 300 }, finishedAt: new Date(NOW_MS) };
    const asked = (scope: string) => database.job('translate', scope, { basis: { card: '2' } });
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    const other = await queue.enqueue(database.job('translate', 'o', { basis: { card: '1' } }));
    await setJob(id, status, left);
    await setJob(other, status, left);

    expect(await queue.requeueUnlessActive(asked('s'))).toEqual({ kind: 'queued', id });

    await queue.requeue(asked('o'));
    const row = await jobRow(db, id);
    expect(row).toMatchObject({ status: 'queued', attempts: 0, basis: { card: '2' } });
    expect(row).toEqual({ ...(await jobRow(db, other)), id, scope: 's' });
    expect(await db.$count(jobs)).toBe(2);
  });

  test('leaves a queued job as it is, its basis and its checkpoint too', async () => {
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    await setJob(id, 'queued', { attempts: 2, checkpoint: { read: 300 } });
    const before = await jobRow(db, id);
    const asked = database.job('translate', 's', { basis: { card: '2' } });
    expect(await queue.requeueUnlessActive(asked)).toEqual({ kind: 'active', id });
    expect(await jobRow(db, id)).toEqual(before);
    expect(await db.$count(jobs)).toBe(1);
  });

  test('leaves a running job as it is, with no request to run again', async () => {
    const id = await queue.enqueue(database.job('translate', 's', { basis: { card: '1' } }));
    await queue.claim('w', {}, LEASE_MS);
    const before = await jobRow(db, id);
    const asked = database.job('translate', 's', { basis: { card: '2' } });
    expect(await queue.requeueUnlessActive(asked)).toEqual({ kind: 'active', id });
    expect(before).toMatchObject({ status: 'running', runAgain: false });
    expect(await jobRow(db, id)).toEqual(before);
    expect(await db.$count(jobs)).toBe(1);
  });

  test.each(['no', 'a done'])(
    'two at once over %s job: one is queued, one is active',
    async (standing) => {
      if (standing === 'a done') {
        await setJob(await queue.enqueue(database.job('translate', 's')), 'done');
      }
      const asked = ['1', '2'].map((card) => database.job('translate', 's', { basis: { card } }));
      const ends = await Promise.all(asked.map((job) => queue.requeueUnlessActive(job)));
      expect(ends.map(({ kind }) => kind).sort()).toEqual(['active', 'queued']);
      expect(ends[0]?.id).toBe(ends[1]?.id);
      // The basis of the one queued stands: the other changed nothing.
      const queued = asked[ends.findIndex(({ kind }) => kind === 'queued')];
      expect(await jobRow(db, ends[0]?.id ?? 0)).toMatchObject({
        status: 'queued',
        basis: queued?.basis,
      });
      expect(await db.$count(jobs)).toBe(1);
    },
  );

  test('goes by the job another connection adds meanwhile, and by its own job as it was at the call', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const { workspaceId } = database;
    const key = { workspaceId, kind: 'translate', scope: 's' };
    const held = heldJob({ ...key, status: 'queued', basis: { card: '1' } });
    let ended: Promise<RequeueEnd> | undefined;
    try {
      const heldId = await held.locked;
      const asked = database.job('translate', 's', { basis: { card: '2' } });
      ended = queue.requeueUnlessActive(asked);
      await untilWaiting(held, ended);
      asked.scope = 'another';
      held.release();
      await held.done;
      expect(await ended).toEqual({ kind: 'active', id: heldId });
      expect(await jobRow(db, heldId)).toMatchObject({ status: 'queued', basis: { card: '1' } });
      expect(await db.$count(jobs)).toBe(1);
    } finally {
      held.release();
      await held.done;
      await ended?.catch(() => undefined);
    }
  });
});

describe('standing', () => {
  test('gives the job of the key with its state, and null when the key has none', async () => {
    const key = database.job('translate', 's');
    expect(await queue.standing(key)).toBeNull();
    const id = await queue.enqueue(key);
    await queue.enqueue(database.job('translate', 'another'));
    expect(await queue.standing(key)).toEqual({
      id,
      status: 'queued',
      errorClass: null,
      closedReason: null,
      checkpoint: null,
    });
    const failed = { errorClass: 'refusal', closedReason: 'a reason', checkpoint: { next: 40 } };
    await setJob(id, 'failed', failed);
    expect(await queue.standing(key)).toEqual({ id, status: 'failed', ...failed });
  });

  test('a job of a project is not the one of the same scope with no project', async () => {
    const projectId = await insertTestProject(db, database);
    const key = database.job('translate', 's', { projectId });
    const id = await queue.enqueue(key);
    expect(await queue.standing(database.job('translate', 's'))).toBeNull();
    expect(await queue.standing(key)).toMatchObject({ id });
  });

  test('a superseded job stands for nothing', async () => {
    const key = database.job('translate', 's');
    await setJob(await queue.enqueue(key), 'superseded');
    expect(await queue.standing(key)).toBeNull();
  });
});

// Each enqueue of a planning pass looks first. Measured with 50,000 jobs, a pass of 1,000
// enqueues took about 3.1 s when each look read the whole table, 0.15 s through the index.
test('the look for a key’s standing job goes through the unique index', async () => {
  const plan = await planOf(db, standingJob(db, database.job('translate', 's')));
  expect(plan).toContainEqual({ node: 'Index Scan', index: 'jobs_standing_scope' });
  expect(plan.map((step) => step.node)).not.toContain('Seq Scan');
});
