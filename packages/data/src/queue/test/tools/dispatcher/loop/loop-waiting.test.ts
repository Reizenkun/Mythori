import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Job } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  jobRow,
  openQueueDatabase,
} from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  gate,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  runRow,
  until,
  waitOf,
} from '../work-bench.ts';
import { LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

// How many jobs of each kind the run has.
const JOBS_EACH = 3;
// How many more passes the loop makes before a test says that they claimed nothing.
const MORE_PASSES = 5;

let database: QueueDatabase;
let db: Database;
let bench: ReturnType<typeof loopBench> | undefined;
// What a test of single passes works with, and the gate its works wait at.
let passes: ReturnType<typeof passBench> | undefined;
let held: ReturnType<typeof gate>;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  held = gate();
  await emptyWork(db);
});

// Every loop stops, and every job's run ends, before the next test empties the tables.
afterEach(async () => {
  await bench?.stopAll();
  bench = undefined;
  held.open();
  await passes?.settle();
  passes = undefined;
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
    let waits = [waitOf('junior'), waitOf('middle')];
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

    waits = [waitOf('junior')];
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

/** A bench of single passes whose works wait at the gate, with a running run of the workspace. */
async function startedPasses(kinds: readonly JobKind[]): Promise<ReturnType<typeof passBench>> {
  passes = passBench(database, kinds);
  await passes.startRun(database.workspaceId);
  return passes;
}

/** A kind of the role whose works wait at the gate. */
function heldKind(name: string, role: 'junior' | 'middle' = 'junior'): JobKind {
  return countingKind(name, { pass: () => held.pass() }, { role }).kind;
}

describe('the passes while a role is on trial', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('one job is claimed for it, of those whose call has not failed, and a listed one once the hold is gone', async () => {
    const made = await startedPasses([heldKind('one kind'), heldKind('another kind')]);
    const { setup, term, claims, queue } = made;
    // The listed ones are the first in the queue.
    const listed = [
      await queue.enqueue(database.job('one kind', 'listed-1')),
      await queue.enqueue(database.job('one kind', 'listed-2')),
    ];
    const trying = await queue.enqueue(database.job('another kind', 'scope-1'));
    const left = [...listed, await queue.enqueue(database.job('another kind', 'scope-2'))];
    const before = await rowsOf(left);
    let waits = [waitOf('junior', { failedJobIds: listed })];
    setup.waiting = async () => waits;

    await pass(setup, term);

    expect(claims).toEqual([trying]);
    expect(await rowsOf(left)).toEqual(before);

    waits = [];
    await pass(setup, term);

    expect(claims).toEqual([trying, listed[0]]);
    expect(made.faults).toEqual([]);
  });

  test('a listed job is claimed for it when the role has no other', async () => {
    const { setup, term, claims, queue, faults } = await startedPasses([heldKind('one kind')]);
    const only = await queue.enqueue(database.job('one kind', 'scope-1'));
    setup.waiting = async () => [waitOf('junior', { failedJobIds: [only] })];

    await pass(setup, term);

    // The claim that left it out found none.
    expect(claims).toEqual([null, only]);
    expect(faults).toEqual([]);
  });

  test('a listed job whose given-up work still runs is not claimed for it either', async () => {
    const { setup, term, claims, queue, faults } = await startedPasses([heldKind('one kind')]);
    const only = await queue.enqueue(database.job('one kind', 'scope-1'));
    setup.waiting = async () => [waitOf('junior', { failedJobIds: [only] })];
    setup.busy.add(only);
    try {
      await pass(setup, term);
    } finally {
      setup.busy.delete(only);
    }

    expect(claims).toEqual([null, null]);
    expect(faults).toEqual([]);
  });

  test('a listed job is left queued when the lead is lost while the claim without it is answered', async () => {
    const made = await startedPasses([heldKind('one kind')]);
    const { setup, term, claims, queue, lead } = made;
    const only = await queue.enqueue(database.job('one kind', 'scope-1'));
    const before = await rowsOf([only]);
    setup.waiting = async () => [waitOf('junior', { failedJobIds: [only] })];
    const { claim } = setup.queue;
    const losing: typeof claim = async (...args) => {
      const claimed = await claim(...args);
      lead.isLeading = false;
      return claimed;
    };
    setup.queue = { ...setup.queue, claim: losing };

    await pass(setup, term);

    expect(claims).toEqual([null]);
    expect(await rowsOf([only])).toEqual(before);
    expect(made.faults).toEqual([]);
  });

  test('the jobs of the other roles and of the other workspaces are claimed as ever', async () => {
    const made = await startedPasses([heldKind('on trial'), heldKind('free', 'middle')]);
    const { setup, term, claims, queue, faults } = made;
    const elsewhere = database.otherWorkspaceId;
    await made.startRun(elsewhere);
    const listed = await queue.enqueue(database.job('on trial', 'scope-1'));
    const ofOtherRole = [
      await queue.enqueue(database.job('free', 'scope-1')),
      await queue.enqueue(database.job('free', 'scope-2')),
    ];
    const ofOtherWorkspace = [
      await queue.enqueue(database.job('on trial', 'scope-1', { workspaceId: elsewhere })),
      await queue.enqueue(database.job('on trial', 'scope-2', { workspaceId: elsewhere })),
    ];
    setup.waiting = async (workspaceId) =>
      workspaceId === database.workspaceId ? [waitOf('junior', { failedJobIds: [listed] })] : [];

    await pass(setup, term);

    // The last claim is the other workspace's: its middle role has places left, and no job.
    expect(claims).toEqual([...ofOtherRole, null, listed, ...ofOtherWorkspace, null]);
    expect(faults).toEqual([]);
  });

  test('with no hold a pass claims each job once and ends at the first claim that finds none', async () => {
    const { setup, term, claims, queue, faults } = await startedPasses([heldKind('one kind')]);
    setup.limits = async () => ({ junior: JOBS_EACH + 2 });
    const ids: number[] = [];
    for (let scope = 0; scope < JOBS_EACH; scope += 1) {
      ids.push(await queue.enqueue(database.job('one kind', `scope-${scope}`)));
    }

    await pass(setup, term);
    expect(claims).toEqual([...ids, null]);

    await pass(setup, term);
    expect(claims).toEqual([...ids, null, null]);
    expect(faults).toEqual([]);
  });
});
