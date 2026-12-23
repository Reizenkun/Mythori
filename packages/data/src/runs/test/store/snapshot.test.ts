import { setTimeout as delay } from 'node:timers/promises';
import { JOBS_AT_WORK_LIMIT, roleHoldView, runSnapshot } from '@mythori/shared/contract/run-api.ts';
import { jobIdentity } from '@mythori/shared/schemas/events.ts';
import { jobStatus } from '@mythori/shared/schemas/jobs.ts';
import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { runReport } from '@mythori/shared/schemas/runs.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { RunReport } from '@mythori/shared/types/runs.ts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ZodError } from 'zod';
import type { Database } from '../../../database/index.ts';
import { jobs, roleHolds, runs } from '../../../database/index.ts';
import type { JobStatus } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { reportOf } from '../../store/report.ts';
import { snapshotOf } from '../../store/snapshot.ts';
import { createRunControl } from '../../tools/run-control.ts';
import type { EndedRun, Run, RunControl } from '../../types/runs.ts';
import type { RunsDatabase } from '../../types/runs-database.ts';
import { closeRunsDatabase, emptyRuns, openRunsDatabase, recordingHub } from '../runs-database.ts';

const START_MS = 1_000_000;
const END_MS = START_MS + 60_000;
const HELD_MS = START_MS + 1_000;
const RETRY_MS = START_MS + 31_000;
const KIND = 'translate';
const NO_JOBS: RunReport = {
  jobs: 0,
  done: 0,
  failed: 0,
  stale: 0,
  split: 0,
  cancelled: 0,
  waiting: 0,
  running: 0,
  left: 0,
  unlisted: 0,
  reasons: [],
};

// How long a test waits for a statement to come to wait for a lock: over in milliseconds on a
// quiet machine, in seconds under the load of a full run.
const LOCK_WAIT_LIMIT_MS = 30_000;
const LOCK_WAIT_POLL_MS = 10;
// Longer than that wait, so that a wait that ran out says what it waited for.
const SNAPSHOT_TEST_TIMEOUT_MS = 2 * LOCK_WAIT_LIMIT_MS;

let database: RunsDatabase;
let db: Database;
let clock: number;
let control: RunControl;

beforeAll(async () => {
  database = await openRunsDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeRunsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyRuns(db);
  clock = START_MS;
  control = createRunControl({ db, hub: recordingHub().hub, now: () => clock });
}, TEST_DATABASE_TIMEOUT_MS);

function startRun(workspaceId: string = database.workspaceId): Promise<Run> {
  return control.start({ workspaceId, startedBy: database.userId });
}

/** Ends the run; a run that did not end is an error. */
async function ended(run: Run): Promise<EndedRun> {
  const end = await control.end(run.id);
  if (end === null) {
    throw new Error(`run ${run.id} did not end`);
  }
  return end;
}

interface JobRow {
  scope: string;
  status: JobStatus;
  /** The run the job is of; null for a job no run has taken. */
  run: Run | null;
}

/** A job's row as the queue would leave it, in the run's workspace or the test database's own. */
function jobRow({ scope, status, run }: JobRow): typeof jobs.$inferInsert {
  const workspaceId = run?.workspaceId ?? database.workspaceId;
  return { workspaceId, kind: KIND, scope, status, runId: run?.id ?? null };
}

/** A waiting role's row, in the test database's own workspace unless changed. */
function holdRow(
  field: ModelField,
  changed: Partial<typeof roleHolds.$inferInsert> = {},
): typeof roleHolds.$inferInsert {
  return {
    workspaceId: database.workspaceId,
    field,
    reason: 'transient',
    since: new Date(HELD_MS),
    retryAt: new Date(RETRY_MS),
    ...changed,
  };
}

function atWork(ids: readonly number[], scopes: readonly string[]) {
  return ids.map((id, index) => ({ id, kind: KIND, scope: scopes[index] }));
}

/** Resolves once a statement on the test's server waits for a lock; throws when none does in time. */
async function untilLockWait(): Promise<void> {
  const deadline = performance.now() + LOCK_WAIT_LIMIT_MS;
  while (performance.now() < deadline) {
    const result = await db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_locks where not granted`,
    );
    if ((result.rows[0]?.waiting ?? 0) > 0) {
      return;
    }
    await delay(LOCK_WAIT_POLL_MS);
  }
  throw new Error(`no statement came to wait for a lock within ${LOCK_WAIT_LIMIT_MS} ms`);
}

describe('the snapshot of a workspace', { timeout: SNAPSHOT_TEST_TIMEOUT_MS }, () => {
  test('that never had a run holds none, and no job and no waiting role', async () => {
    expect(await snapshotOf(db, database.workspaceId)).toEqual({
      run: null,
      jobsAtWork: [],
      holds: [],
    });
  });

  test('with a live run counts its jobs as they stand', async () => {
    const run = await startRun();
    const rows = jobStatus.options.map((status) => jobRow({ scope: status, status, run }));
    await db
      .insert(jobs)
      .values([...rows, jobRow({ scope: 'other', status: 'queued', run: null })]);
    const snapshot = await snapshotOf(db, database.workspaceId);
    const report = await db.transaction((transaction) => reportOf(transaction, run));
    expect(report).toMatchObject({ jobs: jobStatus.options.length, left: 3 });
    expect(snapshot.run).toEqual({
      id: run.id,
      state: 'running',
      startedAt: START_MS,
      endedAt: null,
      report,
    });
  });

  test('with an ended run gives its stored report, whatever was added since', async () => {
    const run = await startRun();
    await db.insert(jobs).values(jobRow({ scope: 'done', status: 'done', run }));
    clock = END_MS;
    const { report } = await ended(run);
    await db.insert(jobs).values(jobRow({ scope: 'later', status: 'queued', run: null }));
    expect(report).toEqual({ ...NO_JOBS, jobs: 1, done: 1 });
    expect(await snapshotOf(db, database.workspaceId)).toEqual({
      run: { id: run.id, state: 'ended', startedAt: START_MS, endedAt: END_MS, report },
      jobsAtWork: [],
      holds: [],
    });
  });

  test('shows the newest run: the later of two that started at once, then a live one', async () => {
    await ended(await startRun());
    const second = await startRun();
    await ended(second);
    expect((await snapshotOf(db, database.workspaceId)).run).toMatchObject({
      id: second.id,
      state: 'ended',
    });
    const live = await startRun();
    expect((await snapshotOf(db, database.workspaceId)).run).toMatchObject({
      id: live.id,
      state: 'running',
    });
  });

  test('holds nothing of another workspace', async () => {
    const own = await startRun();
    const other = await startRun(database.otherWorkspaceId);
    await db
      .insert(jobs)
      .values([
        jobRow({ scope: 'own', status: 'running', run: own }),
        jobRow({ scope: 'other 1', status: 'running', run: other }),
        jobRow({ scope: 'other 2', status: 'running', run: other }),
      ]);
    await db
      .insert(roleHolds)
      .values([holdRow('junior'), holdRow('middle', { workspaceId: database.otherWorkspaceId })]);
    const ownReport = { ...NO_JOBS, jobs: 1, running: 1, left: 1 };
    expect(await snapshotOf(db, database.workspaceId)).toMatchObject({
      run: { id: own.id, report: ownReport },
      jobsAtWork: atWork([1], ['own']),
      holds: [{ field: 'junior' }],
    });
    const otherReport = { ...NO_JOBS, jobs: 2, running: 2, left: 2 };
    expect(await snapshotOf(db, database.otherWorkspaceId)).toMatchObject({
      run: { id: other.id, report: otherReport },
      jobsAtWork: atWork([2, 3], ['other 1', 'other 2']),
      holds: [{ field: 'middle' }],
    });
  });

  test('lists the jobs at work by their ids, whichever was taken last', async () => {
    const run = await startRun();
    // The scopes run against the ids: read by the index on the scopes, the jobs come in its order.
    await db
      .insert(jobs)
      .values([
        jobRow({ scope: 'c', status: 'queued', run }),
        jobRow({ scope: 'b', status: 'running', run }),
        jobRow({ scope: 'a', status: 'running', run }),
      ]);
    await db.update(jobs).set({ status: 'running' }).where(eq(jobs.id, 1));
    const { jobsAtWork } = await snapshotOf(db, database.workspaceId);
    expect(jobsAtWork).toEqual(atWork([1, 2, 3], ['c', 'b', 'a']));
  });

  test('lists as many jobs at work as the limit, while the report counts every one', async () => {
    const run = await startRun();
    const scopes = Array.from({ length: JOBS_AT_WORK_LIMIT + 1 }, (_, index) => `scene ${index}`);
    await db.insert(jobs).values(scopes.map((scope) => jobRow({ scope, status: 'running', run })));
    const snapshot = await snapshotOf(db, database.workspaceId);
    const listed = Array.from({ length: JOBS_AT_WORK_LIMIT }, (_, index) => index + 1);
    expect(snapshot.jobsAtWork).toEqual(atWork(listed, scopes));
    expect(snapshot.run?.report.running).toBe(JOBS_AT_WORK_LIMIT + 1);
  });

  test('lists the waiting roles by field, with their times in ms', async () => {
    const detail = 'HTTP 503\nthe service is down';
    const farAheadMs = Date.UTC(2100, 0, 1);
    await db
      .insert(roleHolds)
      .values([
        holdRow('strong', { detail, retryAt: new Date(farAheadMs) }),
        holdRow('junior', { retryAt: new Date(1_000) }),
        holdRow('extraction_agent', { reason: 'no_model', retryAt: null }),
      ]);
    const { holds } = await snapshotOf(db, database.workspaceId);
    const transient = { reason: 'transient', detail: null, since: HELD_MS };
    expect(holds).toEqual([
      { ...transient, field: 'extraction_agent', reason: 'no_model', retryAt: null },
      { ...transient, field: 'junior', retryAt: 1_000 },
      { ...transient, field: 'strong', detail, retryAt: farAheadMs },
    ]);
  });

  test('with every model field held still reads by its schema', async () => {
    await db.insert(roleHolds).values(modelField.options.map((field) => holdRow(field)));
    const snapshot = await snapshotOf(db, database.workspaceId);
    const answer = runSnapshot.parse({ lastEventId: 0, ...snapshot });
    expect(answer.holds.map(({ field }) => field)).toEqual([...modelField.options].sort());
  });

  test('has the fields of its schema and no other', async () => {
    const run = await startRun();
    await db.insert(jobs).values(jobRow({ scope: 'a', status: 'running', run }));
    await db.insert(roleHolds).values(holdRow('junior'));
    const snapshot = await snapshotOf(db, database.workspaceId);
    const answer = { lastEventId: 0, ...snapshot };
    const shape = runSnapshot.shape;
    expect(Object.keys(answer).sort()).toEqual(Object.keys(shape).sort());
    expect(Object.keys(snapshot.run ?? {}).sort()).toEqual(
      Object.keys(shape.run.unwrap().shape).sort(),
    );
    expect(Object.keys(snapshot.run?.report ?? {}).sort()).toEqual(
      Object.keys(runReport.shape).sort(),
    );
    expect(Object.keys(snapshot.jobsAtWork[0] ?? {}).sort()).toEqual(
      Object.keys(jobIdentity.shape).sort(),
    );
    expect(Object.keys(snapshot.holds[0] ?? {}).sort()).toEqual(
      Object.keys(roleHoldView.shape).sort(),
    );
    expect(runSnapshot.parse(answer)).toEqual(answer);
  });

  test('is of one moment: a job taken and a hold placed while it is read are in no part of it', async () => {
    const run = await startRun();
    const reading = await db.transaction(async (transaction) => {
      await transaction.execute(sql`lock table ${jobs} in access exclusive mode`);
      // Its first read, of the run, is over once it waits for the jobs.
      const waiting = snapshotOf(db, database.workspaceId);
      await untilLockWait();
      await transaction.insert(jobs).values(jobRow({ scope: 'a', status: 'running', run }));
      await transaction.insert(roleHolds).values(holdRow('junior'));
      return { waiting };
    });
    expect(await reading.waiting).toMatchObject({
      run: { id: run.id, report: NO_JOBS },
      jobsAtWork: [],
      holds: [],
    });
  });

  test('is refused by name when the stored report of its ended run does not read', async () => {
    const run = await startRun();
    await ended(run);
    await db
      .update(runs)
      .set({ report: { jobs: 'many' } })
      .where(eq(runs.id, run.id));
    await expect(snapshotOf(db, database.workspaceId)).rejects.toMatchObject({
      message: `the stored report of run ${run.id} does not read`,
      cause: expect.any(ZodError),
    });
  });
});
