import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { RunState } from '@mythori/shared/types/runs.ts';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobAttempts, jobs, runs, workspaces } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { claim, nextJob } from '../../store/claim.ts';
import { LOCK_WAIT_LIMIT_MS } from '../../store/ownership.ts';
import { createQueue } from '../../store/queue.ts';
import type { Claimed, JobFilter, Queue, Taker } from '../../types/queue.ts';
import type { QueueDatabase } from '../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
  planOf,
  untilLockWait,
} from '../queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
const EVERY_JOB: JobFilter = {};
const RACED_JOBS = 1000;
const CLAIMERS_AT_ONCE = 8;
const RACE_TIMEOUT_MS = 60_000;
const WAITING_JOBS = 20;
// A statement queues for the held connection at once. The wait gives up well inside a test's own
// timeout, so that a statement that never comes fails with its own reason.
const CONNECTION_WAIT_POLL_MS = 5;
const CONNECTION_WAIT_LIMIT_MS = 2000;
/** PostgreSQL's code for a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
// The longest a held run's row stays held: past the claim's own limit on a wait for it, so that
// the limit ends the wait first, and short of a held test's timeout.
const RUN_HOLD_LIMIT_MS = 10_000;
const HELD_TEST_TIMEOUT_MS = 15_000;
// How far the clock moves while a claim waits for a run's row.
const RUN_WAIT_MS = 1000;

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

/** A new run of the workspace, running unless told otherwise, started by its owner: its id. */
async function newRun(workspaceId: string, state: RunState = 'running'): Promise<number> {
  const [workspace] = await db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (workspace === undefined) {
    throw new Error(`there is no workspace ${workspaceId}`);
  }
  const [run] = await db
    .insert(runs)
    .values({ workspaceId, state, startedBy: workspace.ownerId })
    .returning({ id: runs.id });
  if (run === undefined) {
    throw new Error('the run was not written');
  }
  return run.id;
}

/** A run's row another connection holds locked as an end locks it. */
interface HeldRun {
  locked: Promise<void>;
  /** Lets the holder commit with nothing written. */
  release: () => void;
  /** Lets the holder write the run ended, then commit. */
  end: () => void;
  done: Promise<void>;
}

/**
 * The run's row locked for update, as an end locks it, by a transaction of another connection,
 * until released or ended and for RUN_HOLD_LIMIT_MS at most. Release it in a finally.
 */
function heldRun(runId: number): HeldRun {
  const locked = Promise.withResolvers<void>();
  const letGo = Promise.withResolvers<{ isEnded: boolean }>();
  const holdLimit = setTimeout(() => letGo.resolve({ isEnded: false }), RUN_HOLD_LIMIT_MS);
  const done = db.transaction(async (transaction) => {
    await transaction.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for('update');
    locked.resolve();
    const { isEnded } = await letGo.promise;
    if (isEnded) {
      await transaction.update(runs).set({ state: 'ended' }).where(eq(runs.id, runId));
    }
  });
  // A failed lock ends the wait for it with its own error, not with the test's timeout.
  done.catch((error: unknown) => locked.reject(error));
  const letGoWith = (isEnded: boolean) => (): void => {
    clearTimeout(holdLimit);
    letGo.resolve({ isEnded });
  };
  return { locked: locked.promise, release: letGoWith(false), end: letGoWith(true), done };
}

/** Expects the job to wait as it was before any claim: no run, no attempt. */
async function expectUntaken(id: number): Promise<void> {
  expect(await jobRow(db, id)).toMatchObject({
    status: 'queued',
    runId: null,
    attemptId: null,
    attempts: 0,
  });
  expect(await attemptRows(db)).toEqual([]);
}

/** A pool of one connection on the test's own database, and the transaction that holds it. */
interface HeldPool {
  db: Database;
  /** Resolves once the holder has the connection. */
  started: Promise<void>;
  /** Resolves once a statement waits in the pool's queue for the held connection. */
  untilWaiting(): Promise<void>;
  /** Lets the holder end, so that the waiting statement takes the connection. */
  release(): void;
  /** Releases the holder and ends the pool: for a finally. */
  end(): Promise<void>;
}

/**
 * A second pool on the test's own database, of one connection, which a transaction holds until
 * released: a claim or a heartbeat made through it waits for that connection.
 */
function heldPoolOfOne(): HeldPool {
  // drizzle keeps the pool it was opened on as $client; the part's Database type leaves it out.
  const shared = (db as Database & { $client: Pool }).$client;
  // pg keeps the password out of the options' enumerable keys, so a spread would drop it.
  const pool = new pg.Pool({ ...shared.options, password: shared.options.password, max: 1 });
  const heldDb = drizzle(pool);
  const started = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const holding = heldDb.transaction(async () => {
    started.resolve();
    await released.promise;
  });
  // A holder that cannot start ends the wait with its own error, not with the test's timeout.
  holding.catch((error: unknown) => started.reject(error));
  const untilWaiting = async (): Promise<void> => {
    const deadline = Date.now() + CONNECTION_WAIT_LIMIT_MS;
    while (pool.waitingCount === 0) {
      if (Date.now() > deadline) {
        throw new Error('no statement came to wait for the held connection');
      }
      await delay(CONNECTION_WAIT_POLL_MS);
    }
  };
  const release = (): void => released.resolve();
  const end = async (): Promise<void> => {
    release();
    await Promise.allSettled([holding]);
    await pool.end();
  };
  return { db: heldDb, started: started.promise, untilWaiting, release, end };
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

  // The scopes run against the order of insertion, so neither the priority nor the scope can
  // give the order.
  test('two jobs of one priority are claimed in insertion order', async () => {
    await queue.enqueue(database.job('translate', 'b'));
    await queue.enqueue(database.job('translate', 'a'));
    const first = await claimOne('w');
    const second = await claimOne('w');
    expect([first.job.scope, second.job.scope]).toEqual(['b', 'a']);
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

  test('counts the lease from when the claim has its connection, not from when it was asked', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const held = heldPoolOfOne();
    try {
      await held.started;
      const claiming = createQueue(held.db, () => clock).claim('w1', EVERY_JOB, LEASE_MS);
      await held.untilWaiting();
      clock += LEASE_MS + 1;
      held.release();
      const taken = await claiming;
      expect(taken?.job.leaseUntil).toEqual(new Date(clock + LEASE_MS));
      expect(await attemptRows(db)).toMatchObject([
        { attemptId: taken?.attemptId, startedAt: new Date(clock) },
      ]);
      expect(await queue.claim('w2', EVERY_JOB, LEASE_MS)).toBeNull();
    } finally {
      await held.end();
    }
  });

  test('takes the job the filter named at the call, though the filter changes meanwhile', async () => {
    const workspaceId = database.otherWorkspaceId;
    await queue.enqueue(database.job('translate', 'changed'));
    const id = await queue.enqueue(database.job('analyze', 'named', { workspaceId }));
    const kinds = ['analyze'];
    const exceptIds: number[] = [];
    const filter: JobFilter = { workspaceId, kinds, exceptIds };
    const held = heldPoolOfOne();
    try {
      await held.started;
      const claiming = createQueue(held.db, () => clock).claim('w', filter, LEASE_MS);
      await held.untilWaiting();
      filter.workspaceId = database.workspaceId;
      kinds[0] = 'translate';
      exceptIds.push(id);
      held.release();
      expect((await claiming)?.job.id).toBe(id);
    } finally {
      await held.end();
    }
  });
});

describe('claim for a run', () => {
  test('gives the job to the run, in its row and in the job returned', async () => {
    const runId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    const taken = await queue.claim('w', EVERY_JOB, LEASE_MS, runId);
    expect(taken?.job).toMatchObject({ id, runId });
    expect((await jobRow(db, id)).runId).toBe(runId);
  });

  test('a claim with no run leaves the job the run it had', async () => {
    const runId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    await queue.claim('w1', EVERY_JOB, SHORT_LEASE_MS, runId);
    clock += SHORT_LEASE_MS + 1;
    const taken = await claimOne('w2');
    expect(taken.job).toMatchObject({ id, runId, attempts: 2 });
    expect((await jobRow(db, id)).runId).toBe(runId);
  });

  test('a run of another workspace is refused, and the job still waits with no attempt', async () => {
    const runId = await newRun(database.otherWorkspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    await expect(queue.claim('w', EVERY_JOB, LEASE_MS, runId)).rejects.toHaveProperty(
      'cause.code',
      FOREIGN_KEY_VIOLATION,
    );
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      runId: null,
      attemptId: null,
      attempts: 0,
    });
    expect(await attemptRows(db)).toEqual([]);
  });

  test('takes the job for the worker and the run given at the call, though the taker changes meanwhile', async () => {
    const runId = await newRun(database.workspaceId);
    const laterRunId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    const taker: Taker = { worker: 'w1', runId };
    const claiming = claim({ db, now: () => clock }, taker, EVERY_JOB, LEASE_MS);
    taker.worker = 'w2';
    taker.runId = laterRunId;
    const taken = await claiming;
    expect(taken?.job).toMatchObject({ id, runId });
    expect(await attemptRows(db)).toMatchObject([{ attemptId: taken?.attemptId, worker: 'w1' }]);
  });

  test.each<RunState>(['paused', 'stopping', 'ended'])('a %s run takes nothing', async (state) => {
    const runId = await newRun(database.workspaceId, state);
    const id = await queue.enqueue(database.job('translate', 's'));
    expect(await queue.claim('w', EVERY_JOB, LEASE_MS, runId)).toBeNull();
    await expectUntaken(id);
  });

  test('a claim that waited for the run’s end takes nothing', async () => {
    const runId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    const held = heldRun(runId);
    try {
      await held.locked;
      const claiming = queue.claim('w', EVERY_JOB, LEASE_MS, runId);
      await untilLockWait(db);
      held.end();
      expect(await claiming).toBeNull();
    } finally {
      held.release();
      await held.done;
    }
    await expectUntaken(id);
  });

  test('a claim waits for a held run row five seconds at most', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const runId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    const held = heldRun(runId);
    try {
      await held.locked;
      const startedMs = performance.now();
      await expect(queue.claim('w', EVERY_JOB, LEASE_MS, runId)).rejects.toHaveProperty(
        'cause.code',
        LOCK_NOT_AVAILABLE,
      );
      expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
    } finally {
      held.release();
      await held.done;
    }
    await expectUntaken(id);
  });

  test('the lease counts from after the wait for the run’s row', async () => {
    const runId = await newRun(database.workspaceId);
    await queue.enqueue(database.job('translate', 's'));
    const held = heldRun(runId);
    try {
      await held.locked;
      const claiming = queue.claim('w', EVERY_JOB, LEASE_MS, runId);
      await untilLockWait(db);
      clock += RUN_WAIT_MS;
      held.release();
      const taken = await claiming;
      expect(taken?.job.leaseUntil).toEqual(new Date(clock + LEASE_MS));
    } finally {
      held.release();
      await held.done;
    }
  });

  test('a claim with no run takes a job whose run has ended', async () => {
    const runId = await newRun(database.workspaceId);
    const id = await queue.enqueue(database.job('translate', 's'));
    await queue.claim('w1', EVERY_JOB, SHORT_LEASE_MS, runId);
    await db.update(runs).set({ state: 'ended' }).where(eq(runs.id, runId));
    clock += SHORT_LEASE_MS + 1;
    const taken = await claimOne('w2');
    expect(taken.job).toMatchObject({ id, runId, attempts: 2 });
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

  // Two beats of one attempt can overlap: the one with the later lease may be written first, and
  // the one that waited for the row after it.
  test('never moves the lease back when an earlier beat is written after a later one', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const running = await claimOne('w1', EVERY_JOB, SHORT_LEASE_MS);
    const laterBeatMs = START_MS + SHORT_LEASE_MS / 2;
    const earlierBeatMs = START_MS + SHORT_LEASE_MS / 4;
    clock = laterBeatMs;
    expect(await queue.heartbeat(running, SHORT_LEASE_MS)).toBe(true);
    clock = earlierBeatMs;
    expect(await queue.heartbeat(running, SHORT_LEASE_MS)).toBe(true);
    expect((await jobRow(db, running.job.id)).leaseUntil).toEqual(
      new Date(laterBeatMs + SHORT_LEASE_MS),
    );
  });

  test('counts the lease from when the beat has its connection, not from when it was asked', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const running = await claimOne('w1');
    const held = heldPoolOfOne();
    try {
      await held.started;
      const beating = createQueue(held.db, () => clock).heartbeat(running, LEASE_MS);
      await held.untilWaiting();
      clock += LEASE_MS + 1;
      held.release();
      expect(await beating).toBe(true);
      expect((await jobRow(db, running.job.id)).leaseUntil).toEqual(new Date(clock + LEASE_MS));
      expect(await queue.claim('w2', EVERY_JOB, LEASE_MS)).toBeNull();
    } finally {
      await held.end();
    }
  });
});

describe('claims at once', () => {
  test('eight claimers take a thousand jobs, each job once', {
    timeout: RACE_TIMEOUT_MS,
  }, async () => {
    for (let i = 0; i < RACED_JOBS; i++) {
      await queue.enqueue(database.job('check', `s${i}`));
    }
    const taken: number[] = [];
    async function claimUntilNone(worker: string): Promise<void> {
      let claimed = await queue.claim(worker, EVERY_JOB, LEASE_MS);
      while (claimed !== null) {
        taken.push(claimed.job.id);
        claimed = await queue.claim(worker, EVERY_JOB, LEASE_MS);
      }
    }
    const claimers = Array.from({ length: CLAIMERS_AT_ONCE }, (_, i) => claimUntilNone(`w${i}`));
    await Promise.all(claimers);
    expect(taken).toHaveLength(RACED_JOBS);
    expect(new Set(taken).size).toBe(RACED_JOBS);
    expect((await queue.counts(EVERY_JOB)).running).toBe(RACED_JOBS);
    expect(await db.$count(jobAttempts)).toBe(RACED_JOBS);
  });

  test('eight claims at once of one expired job give one winner', async () => {
    await queue.enqueue(database.job('translate', 's'));
    const dead = await claimOne('w0', EVERY_JOB, SHORT_LEASE_MS);
    clock += SHORT_LEASE_MS + 1;
    const claims = Array.from({ length: CLAIMERS_AT_ONCE }, (_, i) =>
      queue.claim(`w${i + 1}`, EVERY_JOB, LEASE_MS),
    );
    const winners = (await Promise.all(claims)).filter((claimed) => claimed !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.job.attempts).toBe(2);
    expect(await attemptRows(db)).toMatchObject([
      { attemptId: dead.attemptId, status: 'discarded' },
      { attemptId: winners[0]?.attemptId, status: 'running' },
    ]);
  });
});

// Each deleted job's foreign key looks up its attempts: it reads the index, not every row.
test('a job’s attempts are found through an index', async () => {
  const indexes = await db.execute<{ table_name: string; first_column: string }>(sql`
    select t.relname as table_name, a.attname as first_column
      from pg_index x
      join pg_class t on t.oid = x.indrelid
      join pg_attribute a on a.attrelid = t.oid and a.attnum = x.indkey[0]
     where t.relname = 'job_attempts'`);
  expect(indexes.rows).toContainEqual({ table_name: 'job_attempts', first_column: 'job_id' });
});

// A claim that sorts every waiting job grows slower with the queue: the claim index gives the
// jobs in the claim's own order. The planner reads the plan from its statistics, and those of a
// table where no job waits, as a race of claims leaves them, make it sort the few rows that
// match instead: the test gives it the statistics of jobs waiting, the case the index is for.
test.each<JobFilter>([EVERY_JOB, { belowWorkerDeaths: 2 }])(
  'a claim of %o picks its job through the claim index, with no sort',
  async (filter) => {
    for (let i = 0; i < WAITING_JOBS; i++) {
      await queue.enqueue(database.job('translate', `s${i}`));
    }
    await db.execute(sql`analyze ${jobs}`);
    const plan = await planOf(db, nextJob(db, new Date(clock), filter));
    expect(plan).toContainEqual({ node: 'Index Scan', index: 'jobs_claim' });
    const nodes = plan.map((step) => step.node);
    expect(nodes).not.toContain('Sort');
    expect(nodes).not.toContain('Seq Scan');
  },
);
