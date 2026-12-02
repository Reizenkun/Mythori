import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { jobAttempts, jobs } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { nextJob } from '../store/claim.ts';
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
  planOf,
} from './queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
const EVERY_JOB: JobFilter = {};
const RACED_JOBS = 1000;
const CLAIMERS_AT_ONCE = 8;
const RACE_TIMEOUT_MS = 60_000;
const WAITING_JOBS = 20;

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

/**
 * A second pool on the test's own database, of one connection: a claim made through it while
 * that connection is taken waits for it.
 */
function poolOfOne(): { db: Database; pool: Pool } {
  // drizzle keeps the pool it was opened on as $client; the part's Database type leaves it out.
  const shared = (db as Database & { $client: Pool }).$client;
  // pg keeps the password out of the options' enumerable keys, so a spread would drop it.
  const pool = new pg.Pool({ ...shared.options, password: shared.options.password, max: 1 });
  return { db: drizzle(pool), pool };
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
    const single = poolOfOne();
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const holding = single.db.transaction(async () => {
      started.resolve();
      await released.promise;
    });
    // A holder that cannot start ends the wait with its own error, not with the test's timeout.
    holding.catch((error: unknown) => started.reject(error));
    try {
      await started.promise;
      const claiming = createQueue(single.db, () => clock).claim('w1', EVERY_JOB, LEASE_MS);
      // The claim waits in the pool's queue for its one connection, which the holder keeps.
      expect(single.pool.waitingCount).toBe(1);
      clock += LEASE_MS + 1;
      released.resolve();
      const taken = await claiming;
      expect(taken?.job.leaseUntil).toEqual(new Date(clock + LEASE_MS));
      expect(await attemptRows(db)).toMatchObject([
        { attemptId: taken?.attemptId, startedAt: new Date(clock) },
      ]);
      expect(await queue.claim('w2', EVERY_JOB, LEASE_MS)).toBeNull();
    } finally {
      released.resolve();
      await Promise.allSettled([holding]);
      await single.pool.end();
    }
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
test('a claim picks its job through the claim index, with no sort', async () => {
  for (let i = 0; i < WAITING_JOBS; i++) {
    await queue.enqueue(database.job('translate', `s${i}`));
  }
  await db.execute(sql`analyze ${jobs}`);
  const plan = await planOf(db, nextJob(db, new Date(clock), EVERY_JOB));
  expect(plan).toContainEqual({ node: 'Index Scan', index: 'jobs_claim' });
  const nodes = plan.map((step) => step.node);
  expect(nodes).not.toContain('Sort');
  expect(nodes).not.toContain('Seq Scan');
});
