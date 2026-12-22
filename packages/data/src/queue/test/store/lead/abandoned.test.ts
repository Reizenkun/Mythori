import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { databaseOn, jobAttempts, jobs, ownConnection } from '../../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import {
  limitReturn,
  RETURN_STATEMENT_LIMIT_MS,
  returnAbandoned,
} from '../../../store/lead/abandoned.ts';
import { LOCK_WAIT_LIMIT_MS } from '../../../store/ownership.ts';
import { createQueue } from '../../../store/queue.ts';
import type {
  Claimed,
  JobBasis,
  JobFilter,
  JobWrite,
  Querier,
  Queue,
} from '../../../types/queue.ts';
import type { QueueDatabase } from '../../../types/queue-database.ts';
import {
  attemptOf,
  attemptRows,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LEASE_MS,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
  returnedByLead,
} from '../../queue-database.ts';

const START_MS = 1_000_000;
// A lease the tests outlive by moving the clock past it.
const SHORT_LEASE_MS = 1000;
// How far the clock moves between the claims and the return: less than the usual lease.
const RETURN_AFTER_MS = 2000;
const EVERY_JOB: JobFilter = {};
// Longer than the queue's wait for a row, so that the wait's own limit ends it first.
const HELD_TEST_TIMEOUT_MS = 15_000;
const MANY_JOBS = 200;
// Two hundred enqueues and claims, one transaction each.
const MANY_JOBS_TIMEOUT_MS = 60_000;
const ENDED_BY_TEST = 'ended by the test';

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

/** A job of its own scope, taken with the usual lease by a worker that then dies with it. */
async function runningJob(scope: string, basis?: JobBasis): Promise<Claimed> {
  const id = await queue.enqueue(database.job('translate', scope, { basis }));
  const claimed = await claimOne(queue);
  expect(claimed.job.id).toBe(id);
  return claimed;
}

/** Every job's row, the first made first. */
async function jobRows(): Promise<(typeof jobs.$inferSelect)[]> {
  return await db.select().from(jobs).orderBy(asc(jobs.id));
}

/** The session's limits on one statement and on an idle wait in a transaction, as the server says. */
async function limitsOf(
  querier: Querier,
): Promise<{ statement: string; idle: string } | undefined> {
  const result = await querier.execute<{ statement: string; idle: string }>(
    sql`select current_setting('statement_timeout') as statement,
      current_setting('idle_in_transaction_session_timeout') as idle`,
  );
  return result.rows[0];
}

describe('returnAbandoned', () => {
  test('returns running jobs to the queue, keeping what they had but the dead attempt, and discards their attempts', async () => {
    const first = await runningJob('a', { facts: 'v1' });
    expect(await queue.checkpoint(first, { line: 3 }, noWrite)).toBe(true);
    const failing = await runningJob('b');
    const failure = { retry: true, usage: { costUsd: 0.25 } };
    expect(await queue.fail(failing, 'transient', failure)).toBe('queued');
    const second = await claimOne(queue);
    const before = [await jobRow(db, first.job.id), await jobRow(db, second.job.id)];
    expect(before[0]).toMatchObject({
      attempts: 1,
      basis: { facts: 'v1' },
      checkpoint: { line: 3 },
    });
    expect(before[1]).toMatchObject({ attempts: 2, errorClass: 'transient', costUsd: 0.25 });
    clock += RETURN_AFTER_MS;
    expect(await returnedByLead(queue)).toBe(2);
    // Each gets back the attempt its dead worker's claim counted, 1 and 2 becoming 0 and 1, and
    // has the death of that worker counted.
    for (const row of before) {
      const attempts = row.attempts - 1;
      const workerDeaths = row.workerDeaths + 1;
      const returned = {
        ...row,
        status: 'queued',
        attempts,
        workerDeaths,
        attemptId: null,
        leaseUntil: null,
      };
      expect(await jobRow(db, row.id)).toEqual(returned);
    }
    for (const claimed of [first, second]) {
      expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
        status: 'discarded',
        endedAt: new Date(clock),
      });
    }
  });

  test('returns a job whose lease is still live, as it does one whose lease ran out', async () => {
    const live = await runningJob('live');
    const outId = await queue.enqueue(database.job('translate', 'out'));
    expect((await queue.claim('w', EVERY_JOB, SHORT_LEASE_MS))?.job.id).toBe(outId);
    clock += SHORT_LEASE_MS + 1;
    expect(live.job.leaseUntil?.getTime()).toBeGreaterThan(clock);
    expect(await returnedByLead(queue)).toBe(2);
    expect((await jobRow(db, live.job.id)).status).toBe('queued');
    expect((await jobRow(db, outId)).status).toBe('queued');
  });

  test('gives the jobs it returned with their workspace, kind and scope, the lowest id first', async () => {
    const kept = await runningJob('kept');
    const done = await runningJob('done');
    expect(await queue.complete(done, noWrite)).toBe('done');
    const first = await queue.enqueue(database.job('translate', 'first'));
    const { otherWorkspaceId } = database;
    const second = { ...database.job('check', 'second'), workspaceId: otherWorkspaceId };
    const secondId = await queue.enqueue(second);
    // Claimed in the other order, so that the table holds the second's row before the first's.
    expect((await queue.claim('w', { kinds: ['check'] }, LEASE_MS))?.job.id).toBe(secondId);
    expect((await queue.claim('w', { kinds: ['translate'] }, LEASE_MS))?.job.id).toBe(first);
    await queue.requeue(second);
    expect((await jobRow(db, secondId)).runAgain).toBe(true);
    await queue.enqueue(database.job('translate', 'waiting'));

    const returned = await returnAbandoned({ db, now: () => clock }, [kept.job.id]);

    expect(returned).toEqual([
      { id: first, workspaceId: database.workspaceId, kind: 'translate', scope: 'first' },
      { id: secondId, workspaceId: otherWorkspaceId, kind: 'check', scope: 'second' },
    ]);
  });

  test('leaves the jobs that are not running and the attempts that have ended as they are', async () => {
    // Taken first: a job handed back below waits, and a claim would take it before a later one.
    const running = await runningJob('running');
    const done = await runningJob('done');
    expect(await queue.complete(done, noWrite)).toBe('done');
    const failed = await runningJob('failed');
    expect(await queue.fail(failed, 'refusal', { retry: false })).toBe('failed');
    const handedBack = await runningJob('handed back');
    expect(await queue.handBack(handedBack)).toBe(true);
    const cancelled = await queue.enqueue(database.job('translate', 'cancelled'));
    await queue.cancel(cancelled);
    const othersBefore = (await jobRows()).filter((row) => row.id !== running.job.id);
    const endedBefore = (await attemptRows(db)).filter((row) => row.status !== 'running');
    expect(await returnedByLead(queue)).toBe(1);
    const othersAfter = (await jobRows()).filter((row) => row.id !== running.job.id);
    const endedAfter = (await attemptRows(db)).filter((row) => row.attemptId !== running.attemptId);
    expect(othersAfter).toEqual(othersBefore);
    expect(endedAfter).toEqual(endedBefore);
  });

  test('starts over a running job that was asked to run again, from the basis that request gave', async () => {
    const claimed = await runningJob('s', { facts: 'v1' });
    expect(await queue.checkpoint(claimed, { line: 3 }, noWrite)).toBe(true);
    await queue.requeue(database.job('translate', 's', { basis: { facts: 'v2' } }));
    expect((await jobRow(db, claimed.job.id)).runAgain).toBe(true);
    expect(await returnedByLead(queue)).toBe(1);
    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'queued',
      basis: { facts: 'v2' },
      runAgain: false,
      runAgainBasis: null,
      checkpoint: null,
      attempts: 0,
      attemptId: null,
      leaseUntil: null,
    });
    expect((await attemptOf(db, claimed.attemptId)).status).toBe('discarded');
  });

  test('a running job asked to run again keeps nothing of how it ended', async () => {
    const claimed = await runningJob('s');
    await queue.requeue(database.job('translate', 's', { basis: { facts: 'v2' } }));
    // No way of the queue leaves an end on a running row: it is written here, so that the return
    // is seen to clear every column of how a job ended.
    const ended = { closedReason: ENDED_BY_TEST, finishedAt: new Date(clock) };
    await db.update(jobs).set(ended).where(eq(jobs.id, claimed.job.id));
    expect(await jobRow(db, claimed.job.id)).toMatchObject(ended);
    expect(await returnedByLead(queue)).toBe(1);
    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      closedReason: null,
      finishedAt: null,
    });
  });

  test('a late word of an abandoned attempt is lost, and what it spent is kept once', async () => {
    const abandoned = await runningJob('s');
    expect(await returnedByLead(queue)).toBe(1);
    let writes = 0;
    const write: JobWrite = async () => {
      writes += 1;
    };
    expect(await queue.complete(abandoned, write, { costUsd: 0.25 })).toBe('lost');
    const lateFailure = { retry: true, usage: { costUsd: 0.25 } };
    expect(await queue.fail(abandoned, 'aborted', lateFailure)).toBe('lost');
    expect(writes).toBe(0);
    expect(await jobRow(db, abandoned.job.id)).toMatchObject({ status: 'queued', costUsd: 0.25 });
    expect(await attemptOf(db, abandoned.attemptId)).toMatchObject({
      status: 'discarded',
      costUsd: 0.25,
    });
  });

  test('a returned job is taken again and done once', async () => {
    const abandoned = await runningJob('s');
    expect(await returnedByLead(queue)).toBe(1);
    let writes = 0;
    const write: JobWrite = async () => {
      writes += 1;
    };
    const again = await claimOne(queue, 'w2');
    expect(again.job).toMatchObject({ id: abandoned.job.id, attempts: 1 });
    expect(await queue.complete(abandoned, write)).toBe('lost');
    expect(await queue.complete(again, write)).toBe('done');
    expect(writes).toBe(1);
  });

  test('a job whose worker died three times spends no attempt on the deaths', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    for (let death = 1; death <= 3; death += 1) {
      expect((await claimOne(queue)).job).toMatchObject({ id, attempts: 1 });
      expect(await returnedByLead(queue)).toBe(1);
      expect((await jobRow(db, id)).attempts).toBe(0);
    }
    expect((await claimOne(queue)).job).toMatchObject({ id, attempts: 1 });
  });

  test('counts one more death of its worker in a row at each return', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    for (const deaths of [1, 2]) {
      expect((await claimOne(queue)).job.id).toBe(id);
      expect(await returnedByLead(queue)).toBe(1);
      expect((await jobRow(db, id)).workerDeaths).toBe(deaths);
    }
  });

  test('starts the count of worker deaths over for a job asked to run again', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    for (let death = 1; death <= 2; death += 1) {
      expect((await claimOne(queue)).job.id).toBe(id);
      expect(await returnedByLead(queue)).toBe(1);
    }
    expect((await jobRow(db, id)).workerDeaths).toBe(2);
    expect((await claimOne(queue)).job.id).toBe(id);
    await queue.requeue(database.job('translate', 's'));
    expect(await returnedByLead(queue)).toBe(1);
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', workerDeaths: 0 });
  });

  test("a return gives back the dead worker's attempt alone: a failure counted before stays", async () => {
    const failing = await runningJob('s');
    const { id } = failing.job;
    expect(await queue.fail(failing, 'transient', { retry: true })).toBe('queued');
    expect((await claimOne(queue)).job).toMatchObject({ id, attempts: 2 });
    expect(await returnedByLead(queue)).toBe(1);
    expect((await jobRow(db, id)).attempts).toBe(1);
    expect((await claimOne(queue)).job).toMatchObject({ id, attempts: 2 });
  });

  test('leaves out the running jobs named, as they are, and an empty list leaves none out', async () => {
    const kept = await runningJob('kept');
    const other = await runningJob('other');
    const keptBefore = await jobRow(db, kept.job.id);
    expect(await returnedByLead(queue, [kept.job.id])).toBe(1);
    // Still running under its attempt, with its attempts and its count of worker deaths as they
    // were: only the job returned has a death counted.
    expect(await jobRow(db, kept.job.id)).toEqual(keptBefore);
    expect((await attemptOf(db, kept.attemptId)).status).toBe('running');
    expect(await jobRow(db, other.job.id)).toMatchObject({ status: 'queued', workerDeaths: 1 });
    expect((await attemptOf(db, other.attemptId)).status).toBe('discarded');
    expect(await returnedByLead(queue, [])).toBe(1);
    expect((await jobRow(db, kept.job.id)).status).toBe('queued');
    expect((await attemptOf(db, kept.attemptId)).status).toBe('discarded');
  });

  test('leaves out the jobs named at the call, whatever the caller does to its list after it', async () => {
    const kept = await runningJob('kept');
    const other = await runningJob('other');
    const leftOut = [kept.job.id];
    const returning = returnAbandoned({ db, now: () => clock }, leftOut);
    // Changed while the return waits for its transaction.
    leftOut.splice(0, 1, other.job.id);
    expect((await returning).map((job) => job.id)).toEqual([other.job.id]);
    expect((await jobRow(db, kept.job.id)).status).toBe('running');
    expect((await jobRow(db, other.job.id)).status).toBe('queued');
  });

  test('returns nothing when nothing runs', async () => {
    const id = await queue.enqueue(database.job('translate', 's'));
    const before = await jobRow(db, id);
    expect(await returnAbandoned({ db, now: () => clock })).toEqual([]);
    expect(await jobRow(db, id)).toEqual(before);
  });

  test('gives up after five seconds when another transaction holds one of the running rows', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    await runningJob('a');
    const second = await runningJob('b');
    const jobsBefore = await jobRows();
    const attemptsBefore = await attemptRows(db);
    const held = heldRow(db, second.job.id);
    try {
      await held.locked;
      const startedMs = performance.now();
      const returning = returnedByLead(queue);
      await expect(returning).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
      expect(performance.now() - startedMs).toBeGreaterThanOrEqual(LOCK_WAIT_LIMIT_MS);
      expect(await jobRows()).toEqual(jobsBefore);
      expect(await attemptRows(db)).toEqual(attemptsBefore);
    } finally {
      held.release();
      await held.done;
    }
  });

  test('returns two hundred running jobs in one call', {
    timeout: MANY_JOBS_TIMEOUT_MS,
  }, async () => {
    for (let index = 0; index < MANY_JOBS; index += 1) {
      await queue.enqueue(database.job('translate', `s${index}`));
    }
    for (let index = 0; index < MANY_JOBS; index += 1) {
      await claimOne(queue);
    }
    expect(await returnedByLead(queue)).toBe(MANY_JOBS);
    expect(await queue.counts(EVERY_JOB)).toMatchObject({ queued: MANY_JOBS, running: 0 });
    const stillRunning = await db
      .select()
      .from(jobAttempts)
      .where(eq(jobAttempts.status, 'running'));
    expect(stillRunning).toEqual([]);
  });
});

describe('limitReturn', () => {
  test('limits each statement and each idle wait for the rest of its transaction alone', async () => {
    const limit = `${RETURN_STATEMENT_LIMIT_MS / 1000}s`;
    // One connection, so that the reading after the transaction is of the same session.
    const client = await ownConnection(db);
    try {
      const session = databaseOn(client);
      const inside = await session.transaction(async (transaction) => {
        await limitReturn(transaction);
        return await limitsOf(transaction);
      });
      expect(inside).toEqual({ statement: limit, idle: limit });
      expect(await limitsOf(session)).toEqual({ statement: '0', idle: '0' });
    } finally {
      client.release();
    }
  });
});
