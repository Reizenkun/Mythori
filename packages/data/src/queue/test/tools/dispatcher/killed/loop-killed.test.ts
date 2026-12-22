import { eq, type SQL, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { runs, workspaces } from '../../../../../database/index.ts';
import { createRunControl } from '../../../../../runs/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import type { JobStatus, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../../queue-database.ts';
import { recordingHub } from '../work-bench.ts';
import {
  connectionStringOf,
  faultsOf,
  kill,
  killWorkers,
  leading,
  outputOf,
  polled,
  SESSIONS_GONE_WAIT_MS,
  sessionsGone,
  sessionsOf,
  startWorker,
  stopped,
  WORKER_EXIT_WAIT_MS,
  WORKER_LEAD_WAIT_MS,
  WORKER_STOP_WAIT_MS,
  WORKERS,
  whileAlive,
} from './workers.ts';
import { createWriteStub, STALE_REASON, STUB_KIND } from './write-stub.ts';

const JOBS = 1_025;
// Every 41st scope has its version changed before any worker starts: 25 scopes, spread over the
// whole run.
const CHANGED_EVERY = 41;
const CHANGED = 25;
const AT_ONCE = 8;

// The jobs done at which each kill comes at the earliest, with some still running; and how many
// more than at the last kill, so that the jobs a kill returned are done long before the next one.
const KILL_POINTS = [100, 300, 500] as const;
const KILL_GAP = 100;

// A kill point is a reading of the database, not a time: these limits only end a wait that
// never comes.
const KILL_POINT_WAIT_MS = 60_000;
const ALL_DONE_WAIT_MS = 180_000;
// The test's own setup: the stand-in's rows and the jobs.
const SETUP_MS = 120_000;
// Each named wait at its limit, so that one that runs out fails with its own reason: 990 s.
const KILL_TEST_TIMEOUT_MS =
  SETUP_MS +
  WORKERS.length * WORKER_LEAD_WAIT_MS +
  KILL_POINTS.length * (KILL_POINT_WAIT_MS + WORKER_EXIT_WAIT_MS + SESSIONS_GONE_WAIT_MS) +
  ALL_DONE_WAIT_MS +
  WORKER_STOP_WAIT_MS +
  WORKER_EXIT_WAIT_MS;

type WorkerRun = ReturnType<typeof startWorker>;

let database: QueueDatabase;
let db: Database;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

// Runs before afterAll: the workers are killed, then the cluster is closed. When a worker does not
// close, the cluster is still closed, and its fast stop ends that worker's sessions.
afterEach(killWorkers, WORKER_EXIT_WAIT_MS + 10_000);

function scopeOf(n: number): string {
  return `scope-${n}`;
}

/** The count the query gives as `count`. */
async function countOf(query: SQL): Promise<number> {
  const result = await db.execute<{ count: number }>(query);
  return Number(result.rows[0]?.count);
}

/** Starts the worker and waits until it leads; its sessions must carry its name. */
async function startedWorker(worker: string): Promise<WorkerRun> {
  const connectionString = connectionStringOf(db, worker);
  const run = startWorker({ connectionString, worker, atOnce: AT_ONCE });
  await leading(run);
  // The name in effect, read back from the server while the worker leads.
  expect(
    await sessionsOf(db, worker),
    "the worker's sessions are not seen under its name",
  ).toBeGreaterThanOrEqual(1);
  return run;
}

/**
 * Waits, while the worker lives, until the target is done and some jobs run; gives the counts.
 * The kill is counted from 1.
 */
function killPoint(
  queue: Queue,
  run: WorkerRun,
  kill: number,
  target: number,
): Promise<Record<JobStatus, number>> {
  let counts: Record<JobStatus, number> | null = null;
  return whileAlive(run, `kill point ${kill}`, (signal) =>
    polled({
      read: async () => {
        counts = await queue.counts({});
        if (counts.queued === 0 && counts.running === 0) {
          throw new Error(
            `every job had ended before kill ${kill}: the kill points came too late on this machine`,
          );
        }
        return counts.done >= target && counts.running > 0 ? counts : null;
      },
      what: `kill point ${kill}, ${target} jobs done and some running`,
      limitMs: KILL_POINT_WAIT_MS,
      signal,
      last: () => `the last counts: ${JSON.stringify(counts)}`,
    }),
  );
}

/** The running jobs whose current attempt is the worker's. */
function runningOf(worker: string): Promise<number> {
  return countOf(sql`select count(*)::int as count from jobs j
    join job_attempts a on a.attempt_id = j.attempt_id
    where j.status = 'running' and a.worker = ${worker}`);
}

/** The running jobs whose current attempt is not the worker's; a job with no attempt counts. */
function runningNotOf(worker: string): Promise<number> {
  return countOf(sql`select count(*)::int as count from jobs j
    left join job_attempts a on a.attempt_id = j.attempt_id
    where j.status = 'running' and a.worker is distinct from ${worker}`);
}

/** The running attempts of any other worker. */
function attemptsRunningNotOf(worker: string): Promise<number> {
  return countOf(sql`select count(*)::int as count from job_attempts
    where status = 'running' and worker is distinct from ${worker}`);
}

test('a worker killed mid-work three times leaves no job running without a live worker, and every job is done once', {
  timeout: KILL_TEST_TIMEOUT_MS,
}, async ({ annotate }) => {
  const queue = createQueue(db);
  await createWriteStub(db);
  await db.execute(sql`insert into write_stub (scope, version)
      select 'scope-' || n, '1' from generate_series(1, ${JOBS}::int) as n`);
  for (let n = 1; n <= JOBS; n += 1) {
    await queue.enqueue(database.job(STUB_KIND, scopeOf(n), { basis: { version: '1' } }));
  }
  const changedScopes = Array.from({ length: CHANGED }, (_, index) =>
    scopeOf((index + 1) * CHANGED_EVERY),
  );
  const changed = await db.execute(
    sql`update write_stub set version = '2' where scope in ${changedScopes}`,
  );
  expect(changed.rowCount).toBe(CHANGED);
  const [workspace] = await db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, database.workspaceId));
  if (workspace === undefined) {
    throw new Error(`there is no workspace ${database.workspaceId}`);
  }
  const control = createRunControl({ db, hub: recordingHub().hub });
  const { workspaceId } = database;
  const { id: runId } = await control.start({ workspaceId, startedBy: workspace.ownerId });

  const [firstName] = WORKERS;
  let current = await startedWorker(firstName);
  const started = [current];
  // Judged before each reading of the database: a worker's fault names the cause of a wrong one.
  const expectNoFault = (): void => {
    expect(started.flatMap((run) => faultsOf(run))).toEqual([]);
  };
  const premises: number[] = [];
  let doneAtLastKill = 0;
  for (const [index, point] of KILL_POINTS.entries()) {
    const dead = WORKERS[index];
    const next = WORKERS[index + 1];
    if (dead === undefined || next === undefined) {
      throw new Error(`there is no worker for kill ${index + 1}`);
    }
    const target = Math.max(point, doneAtLastKill + KILL_GAP);
    const reached = await killPoint(queue, current, index + 1, target);
    doneAtLastKill = reached.done;
    await kill(current);
    // No other worker lives during this wait; after it nothing of the dead one can write.
    await sessionsGone(db, dead);
    expectNoFault();
    const premise = await runningOf(dead);
    expect(premise, 'the kill found no job running').toBeGreaterThan(0);
    premises.push(premise);
    current = await startedWorker(next);
    started.push(current);
    expectNoFault();
    expect(await runningNotOf(next)).toBe(0);
    expect(await attemptsRunningNotOf(next)).toBe(0);
  }

  let state: string | undefined;
  let counts: Record<JobStatus, number> | null = null;
  await whileAlive(current, "the run's end", (signal) =>
    polled({
      read: async () => {
        const [row] = await db.select({ state: runs.state }).from(runs).where(eq(runs.id, runId));
        state = row?.state;
        counts = await queue.counts({});
        return state === 'ended' ? true : null;
      },
      what: 'the end of the run',
      limitMs: ALL_DONE_WAIT_MS,
      signal,
      last: () => `the run was ${state}; the last counts: ${JSON.stringify(counts)}`,
    }),
  );
  const code = await stopped(current);
  expectNoFault();
  const output = outputOf(current);
  expect(code, output.stderr).toBe(0);
  expect(output.lines).toContain('stopped');

  const totals = await db.execute<{ deaths: number; most: number }>(
    sql`select coalesce(sum(worker_deaths), 0)::int as deaths,
        coalesce(max(worker_deaths), 0)::int as most from jobs`,
  );
  const most = totals.rows[0]?.most;
  // Told before the database's readings are judged, so that a failed reading shows them too.
  await annotate(
    `the kills found ${premises.join(', ')} jobs running; most deaths of a job: ${most}`,
  );
  const deaths = premises.reduce((sum, premise) => sum + premise, 0);
  // A full join: a job with no row of the stand-in, or a row with no job, is a group of its own.
  const groups = await db.execute(sql`select j.status, s.version, s.writes, j.closed_reason,
        j.attempts, count(*)::int as total
      from jobs j full join write_stub s on s.scope = j.scope
      group by j.status, s.version, s.writes, j.closed_reason, j.attempts
      order by j.status, s.version, s.writes, j.closed_reason, j.attempts`);
  expect(groups.rows).toEqual([
    { status: 'done', version: '1', writes: 1, closed_reason: null, attempts: 1, total: 1_000 },
    {
      status: 'superseded',
      version: '2',
      writes: 0,
      closed_reason: STALE_REASON,
      attempts: 1,
      total: CHANGED,
    },
  ]);
  const attempts = await db.execute(sql`select status, count(*)::int as total,
        count(distinct job_id)::int as jobs
      from job_attempts group by status order by status`);
  expect(attempts.rows).toEqual([
    { status: 'discarded', total: deaths, jobs: expect.any(Number) },
    { status: 'ok', total: JOBS, jobs: JOBS },
  ]);
  const differing = await countOf(sql`select count(*)::int as count from jobs j
      left join (select job_id, count(*)::int as discarded from job_attempts
        where status = 'discarded' group by job_id) d on d.job_id = j.id
      where j.worker_deaths <> coalesce(d.discarded, 0)`);
  expect(differing).toBe(0);
  expect(totals.rows[0]?.deaths).toBe(deaths);
});
