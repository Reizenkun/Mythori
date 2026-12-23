import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { Job } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  jobRow,
  openQueueDatabase,
} from '../../../queue-database.ts';
import { countingKind, emptyWork, PASS_WAIT_MS, runRow, until } from '../work-bench.ts';
import { LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

// How many jobs of each kind the run has.
const JOBS_EACH = 3;
// How many more passes the loop makes before a test says that they claimed nothing.
const MORE_PASSES = 5;

let database: QueueDatabase;
let db: Database;
let bench: ReturnType<typeof loopBench> | undefined;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyWork(db);
}, TEST_ROWS_TIMEOUT_MS);

// Every loop stops, and every job's run ends, before the next test empties the tables.
afterEach(async () => {
  await bench?.stopAll();
  bench = undefined;
}, LOOP_TEST_TIMEOUT_MS);

/** Adds the jobs of the kind, each of a scope of its own. */
async function enqueueEach(made: ReturnType<typeof loopBench>, kind: string): Promise<number[]> {
  const ids: number[] = [];
  for (let scope = 0; scope < JOBS_EACH; scope += 1) {
    ids.push(await made.queue.enqueue(database.job(kind, `scope-${scope}`)));
  }
  return ids;
}

/** Waits until the loop has begun MORE_PASSES passes after this call. */
async function morePasses(made: ReturnType<typeof loopBench>): Promise<void> {
  const before = made.passes();
  await until(
    () => made.passes() >= before + MORE_PASSES,
    `${MORE_PASSES} more passes`,
    PASS_WAIT_MS,
  );
}

async function rowsOf(ids: readonly number[]): Promise<Job[]> {
  return await Promise.all(ids.map((id) => jobRow(db, id)));
}

async function untilDone(ids: readonly number[], what: string): Promise<void> {
  await until(
    async () => (await rowsOf(ids)).every((job) => job.status === 'done'),
    what,
    PASS_WAIT_MS,
  );
}

/** Expects every job to wait as it was added: queued, and no attempt of it counted. */
async function expectUntouched(ids: readonly number[]): Promise<void> {
  const rows = await rowsOf(ids);
  expect(rows.map((job) => [job.id, job.status, job.attempts])).toEqual(
    ids.map((id) => [id, 'queued', 0]),
  );
}

describe('the loop while model roles wait', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('jobs of a role that waits stay queued with no attempt, and are done once it no longer waits', async () => {
    let waits: ModelField[] = ['junior', 'middle'];
    const junior = countingKind('for junior', undefined, { role: 'junior' });
    const middle = countingKind('for middle', undefined, { role: 'middle' });
    bench = loopBench(database, [junior.kind, middle.kind], { waiting: async () => waits });
    const made = bench;
    const ofJunior = await enqueueEach(made, 'for junior');
    const ofMiddle = await enqueueEach(made, 'for middle');
    const run = await made.startRun(database.workspaceId);
    made.start();

    await morePasses(made);

    await expectUntouched([...ofJunior, ...ofMiddle]);
    expect(await attemptRows(db)).toEqual([]);
    expect((await runRow(db, run.id)).state).toBe('running');

    waits = ['junior'];
    await untilDone(ofMiddle, "the middle role's jobs to be done");
    await morePasses(made);

    await expectUntouched(ofJunior);
    expect((await runRow(db, run.id)).state).toBe('running');

    waits = [];
    await untilDone(ofJunior, "the junior role's jobs to be done");

    expect([...junior.written.values(), ...middle.written.values()]).toEqual(
      Array.from({ length: 2 * JOBS_EACH }, () => 1),
    );
    expect(made.faults).toEqual([]);
  });
});
