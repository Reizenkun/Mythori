import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { runReport } from '@mythori/shared/schemas/runs.ts';
import type { RunReport } from '@mythori/shared/types/runs.ts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobs, runs } from '../../../database/index.ts';
import type { NewEvent } from '../../../events/index.ts';
import type { Claimed, Queue } from '../../../queue/index.ts';
import { createQueue, StaleBasisError } from '../../../queue/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { createRunControl } from '../../tools/run-control.ts';
import type { Run, RunControl } from '../../types/runs.ts';
import type { RunsDatabase } from '../../types/runs-database.ts';
import {
  closeRunsDatabase,
  emptyRuns,
  heldRun,
  openRunsDatabase,
  recordingHub,
} from '../runs-database.ts';

const START_MS = 1_000_000;
const END_MS = START_MS + 60_000;
/** A lease no test outlives. */
const LEASE_MS = 60_000;
const STALE_JOBS = 60;
const REASONS_KEPT = 50;
/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
// Not the runs' own limit: one shortened by mistake would move the tests' bound with it.
const ROW_WAIT_MS = 5000;
// Forty and about two hundred calls to the database, one after another: up to 2 s alone, and cut
// off at 6 s and 33 s on a busy machine. Each call's lock wait throws after 5 s, so a slow run
// ends late, never with other counts.
const MANY_JOBS_TIMEOUT_MS = 240_000;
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

let database: RunsDatabase;
let db: Database;
let clock: number;
let published: NewEvent[];
let control: RunControl;
let queue: Queue;

beforeAll(async () => {
  database = await openRunsDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeRunsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyRuns(db);
  clock = START_MS;
  const recording = recordingHub();
  published = recording.published;
  control = createRunControl({ db, hub: recording.hub, now: () => clock });
  queue = createQueue(db, () => clock);
}, TEST_ROWS_TIMEOUT_MS);

function startRun(): Promise<Run> {
  return control.start({ workspaceId: database.workspaceId, startedBy: database.userId });
}

async function runRow(id: number): Promise<Run> {
  const [row] = await db.select().from(runs).where(eq(runs.id, id));
  if (row === undefined) {
    throw new Error(`there is no run ${id}`);
  }
  return row;
}

/** Adds a job of a kind of its own and takes it for the run: no other job is taken. */
async function takenFor(runId: number, kind: string): Promise<Claimed> {
  const { workspaceId } = database;
  await queue.enqueue({ workspaceId, kind, scope: kind });
  const claimed = await queue.claim('w', { workspaceId, kinds: [kind] }, LEASE_MS, runId);
  if (claimed === null) {
    throw new Error(`no job of ${kind} was taken`);
  }
  return claimed;
}

/** The failed and stale jobs the report's reasons count. */
function listedJobs(report: RunReport): number {
  return report.reasons.reduce((sum, group) => sum + group.count, 0);
}

async function noWrite(): Promise<void> {}

function staleWrite(reason: string): () => Promise<void> {
  return async () => {
    throw new StaleBasisError(reason);
  };
}

/** Ends the run; a run that did not end is an error. */
async function ended(run: Run): Promise<RunReport> {
  const end = await control.end(run.id);
  if (end === null) {
    throw new Error(`run ${run.id} did not end`);
  }
  return end.report;
}

test('an empty run ends with every count 0', async () => {
  const run = await startRun();
  expect(await ended(run)).toEqual(NO_JOBS);
  expect((await runRow(run.id)).state).toBe('ended');
});

test('the counts agree with the jobs of the run, and left with the jobs of the workspace', {
  timeout: MANY_JOBS_TIMEOUT_MS,
}, async () => {
  const earlier = await startRun();
  await queue.complete(await takenFor(earlier.id, 'earlier-run'), noWrite);
  await ended(earlier);
  const run = await startRun();
  for (const kind of ['done-1', 'done-2', 'done-3']) {
    await queue.complete(await takenFor(run.id, kind), noWrite);
  }
  for (const kind of ['transient-1', 'transient-2']) {
    await queue.fail(await takenFor(run.id, kind), 'transient', { retry: false });
  }
  const truncatedReason = 'the answer was cut short every time';
  await queue.fail(await takenFor(run.id, 'truncated'), 'truncated', {
    retry: false,
    reason: truncatedReason,
  });
  await queue.complete(await takenFor(run.id, 'stale-1'), staleWrite('the source line changed'));
  await queue.complete(await takenFor(run.id, 'stale-2'), staleWrite('the term was renamed'));
  await queue.split(await takenFor(run.id, 'split'), ['split-a', 'split-b']);
  const half = await queue.claim('w', { kinds: ['split'] }, LEASE_MS, run.id);
  if (half === null) {
    throw new Error('no half was taken');
  }
  await queue.complete(half, noWrite);
  await queue.cancel((await takenFor(run.id, 'cancelled')).job.id);
  await queue.handBack(await takenFor(run.id, 'handed-back'));
  await takenFor(run.id, 'running');
  const { workspaceId, otherWorkspaceId } = database;
  await queue.enqueue({ workspaceId, kind: 'never-taken', scope: '1' });
  await queue.enqueue({ workspaceId, kind: 'never-taken', scope: '2' });
  await queue.enqueue({ workspaceId: otherWorkspaceId, kind: 'other-workspace', scope: '1' });

  const workspaceCounts = await queue.counts({ workspaceId });
  const report = await ended(run);
  expect(report).toEqual({
    jobs: 14,
    done: 4,
    failed: 3,
    stale: 2,
    split: 1,
    cancelled: 1,
    waiting: 2,
    running: 1,
    left: 5,
    unlisted: 0,
    reasons: [
      { of: 'failed', errorClass: 'transient', reason: null, count: 2 },
      { of: 'failed', errorClass: 'truncated', reason: truncatedReason, count: 1 },
      { of: 'stale', errorClass: null, reason: 'the source line changed', count: 1 },
      { of: 'stale', errorClass: null, reason: 'the term was renamed', count: 1 },
    ],
  });
  const parts =
    report.done +
    report.failed +
    report.stale +
    report.split +
    report.cancelled +
    report.waiting +
    report.running;
  expect(report.jobs).toBe(parts);
  expect(report.failed + report.stale).toBe(listedJobs(report) + report.unlisted);
  expect(report.jobs).toBe(
    await db.$count(jobs, and(eq(jobs.workspaceId, workspaceId), eq(jobs.runId, run.id))),
  );
  expect(report.left).toBe(workspaceCounts.queued + workspaceCounts.running);
});

test('sixty stale jobs with sixty reasons keep fifty of the reasons', {
  timeout: MANY_JOBS_TIMEOUT_MS,
}, async () => {
  const run = await startRun();
  const reasons = Array.from({ length: STALE_JOBS }, (_, index) => `reason ${index}`);
  for (const reason of reasons) {
    await queue.complete(await takenFor(run.id, reason), staleWrite(reason));
  }
  const report = await ended(run);
  const unlisted = STALE_JOBS - REASONS_KEPT;
  expect(report).toMatchObject({ jobs: STALE_JOBS, stale: STALE_JOBS, unlisted });
  const kept = report.reasons.map((group) => group.reason);
  expect(kept).toEqual([...reasons].sort().slice(0, REASONS_KEPT));
  expect(report.stale).toBe(listedJobs(report) + report.unlisted);
});

test('the end is written with its report, then announced', async () => {
  const run = await startRun();
  await queue.complete(await takenFor(run.id, 'done'), noWrite);
  clock = END_MS;
  const end = await control.end(run.id);
  const row = await runRow(run.id);
  expect(end).toEqual({ run: row, report: { ...NO_JOBS, jobs: 1, done: 1 } });
  expect(row).toMatchObject({ state: 'ended', endedAt: new Date(END_MS) });
  expect(runReport.parse(row.report)).toEqual(end?.report);
  expect(published.map((event) => [event.type, event.payload])).toEqual([
    ['run.state', { runId: run.id, state: 'running' }],
    ['run.state', { runId: run.id, state: 'ended' }],
    ['run.report', { runId: run.id, report: end?.report }],
  ]);
  expect(published.every((event) => event.channel === WORK_CHANNEL)).toBe(true);
});

test('a stopping run ends', async () => {
  const run = await startRun();
  await control.stop(database.workspaceId);
  expect(await ended(run)).toEqual(NO_JOBS);
  expect((await runRow(run.id)).state).toBe('ended');
});

test('a paused run does not end: nothing is written and nothing announced', async () => {
  const run = await startRun();
  const paused = await control.pause(database.workspaceId);
  const eventsBefore = published.length;
  expect(await control.end(run.id)).toBeNull();
  expect(await runRow(run.id)).toEqual(paused);
  expect(published).toHaveLength(eventsBefore);
});

test('an ended run does not end again', async () => {
  const run = await startRun();
  await ended(run);
  const before = await runRow(run.id);
  const eventsBefore = published.length;
  clock = END_MS;
  expect(await control.end(run.id)).toBeNull();
  expect(await runRow(run.id)).toEqual(before);
  expect(published).toHaveLength(eventsBefore);
});

test('a run that is not there gives null', async () => {
  expect(await control.end(1)).toBeNull();
  expect(published).toEqual([]);
});

test('an end waits for a held run row five seconds at most', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const run = await startRun();
  const held = heldRun(db, run.id);
  try {
    await held.locked;
    const startedMs = performance.now();
    await expect(control.end(run.id)).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    expect(performance.now() - startedMs).toBeGreaterThanOrEqual(ROW_WAIT_MS);
  } finally {
    held.release();
    await held.done;
  }
  expect(await runRow(run.id)).toEqual(run);
  expect(published).toHaveLength(1);
});

test('a job queued again after the end leaves the report as it was', async () => {
  const run = await startRun();
  const done = await takenFor(run.id, 'done');
  await queue.complete(done, noWrite);
  const report = await ended(run);
  await queue.requeue({ workspaceId: database.workspaceId, kind: 'done', scope: 'done' });
  expect((await queue.counts({ workspaceId: database.workspaceId })).queued).toBe(1);
  expect((await runRow(run.id)).report).toEqual(report);
});
