import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, jobRow, openQueueDatabase } from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  gate,
  kindOf,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  runRow,
  until,
} from '../work-bench.ts';

const KIND = 'check';
// A short limit on a work after the stop. It starts at the test's stop, made once the work is at
// its gate; the waits after it run through until, with no bound of their own.
const SHORT_ABORT_LIMIT_MS = 50;

let database: QueueDatabase;
let db: Database;
// The queue the tests add their jobs through.
let queue: Queue;
let bench: ReturnType<typeof passBench> | undefined;
let gates: ReturnType<typeof gate>[] = [];

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyWork(db);
});

// The works a test left at a gate are let go, and their ends waited for, before the next test
// empties the tables.
afterEach(async () => {
  for (const each of gates) {
    each.open();
  }
  gates = [];
  await bench?.settle();
  bench = undefined;
}, PASS_TEST_TIMEOUT_MS);

/** A gate that afterEach opens. */
function held(): ReturnType<typeof gate> {
  const made = gate();
  gates.push(made);
  return made;
}

function benchOf(
  kinds: readonly JobKind[],
  timing?: Parameters<typeof passBench>[2],
): ReturnType<typeof passBench> {
  bench = passBench(database, kinds, timing);
  return bench;
}

async function enqueue(scope: string, workspaceId = database.workspaceId): Promise<number> {
  return await queue.enqueue({ ...database.job(KIND, scope), workspaceId });
}

async function stateOf(run: Run): Promise<Run['state']> {
  return (await runRow(db, run.id)).state;
}

/** The states the run was announced in, in order. */
function announcedStates(stored: ReturnType<typeof passBench>['stored']): unknown[] {
  return stored
    .filter((event) => event.type === 'run.state')
    .map((event) => (event.payload as { state: unknown }).state);
}

describe('the ends of runs', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('a job of an unregistered kind stays queued, and the run ends with it left', async () => {
    const { setup, term, startRun } = benchOf([countingKind(KIND).kind]);
    const id = await queue.enqueue(database.job('unregistered', 'scope-1'));
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    const ended = await runRow(db, run.id);
    expect(ended.state).toBe('ended');
    expect(ended.report).toMatchObject({ jobs: 0, left: 1 });
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', runId: null });
  });

  test('with no kind registered the run ends at once, and nothing is claimed', async () => {
    const { setup, term, claims, startRun } = benchOf([]);
    await enqueue('scope-1');
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(await stateOf(run)).toBe('ended');
    expect(claims).toEqual([]);
  });

  test('a stop aborts the jobs in hand, they hand themselves back, and the next pass ends the run', async () => {
    const signals: AbortSignal[] = [];
    const waitsForAbort = kindOf(KIND, async (context) => {
      signals.push(context.signal);
      await new Promise((resolve) => {
        context.signal.addEventListener('abort', resolve, { once: true });
      });
      return { kind: 'handBack' };
    });
    const { setup, term, control, stored, startRun } = benchOf([waitsForAbort]);
    const ids = [await enqueue('scope-1'), await enqueue('scope-2')];
    const run = await startRun(database.workspaceId);
    await pass(setup, term);
    await until(() => signals.length === 2, 'both works to start', PASS_WAIT_MS);

    await control.stop(database.workspaceId);
    await pass(setup, term);

    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    expect(await stateOf(run)).toBe('stopping');
    await until(() => term.inHand.size === 0, 'both jobs to hand themselves back', PASS_WAIT_MS);
    await pass(setup, term);
    const ended = await runRow(db, run.id);
    expect(ended.state).toBe('ended');
    expect(ended.report).toMatchObject({ jobs: 2, waiting: 2 });
    for (const id of ids) {
      expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
    }
    expect(announcedStates(stored)).toEqual(['running', 'stopping', 'ended']);
  });

  test('a paused run asked to stop is ended at the next pass, though a job of it waits', async () => {
    const { setup, term, control, startRun } = benchOf([countingKind(KIND).kind]);
    const id = await enqueue('scope-1');
    const run = await startRun(database.workspaceId);
    await control.pause(database.workspaceId);
    await control.stop(database.workspaceId);

    await pass(setup, term);

    expect(await stateOf(run)).toBe('ended');
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', runId: null });
  });

  test('a run whose job ignores the stop ends after the give-up, and the job stays busy until its work ends', async () => {
    const ignoring = held();
    const { kind, written } = countingKind(KIND, ignoring);
    const { setup, term, control, faults, startRun } = benchOf([kind], {
      abortLimitMs: SHORT_ABORT_LIMIT_MS,
    });
    const id = await enqueue('scope-1');
    const run = await startRun(database.workspaceId);
    await pass(setup, term);
    await until(ignoring.isEntered, 'the work to come to its gate', PASS_WAIT_MS);

    await control.stop(database.workspaceId);
    await pass(setup, term);
    await until(() => term.inHand.size === 0, 'the job to be given up', PASS_WAIT_MS);
    await pass(setup, term);

    const ended = await runRow(db, run.id);
    expect(ended.state).toBe('ended');
    expect(ended.report).toMatchObject({ jobs: 1, waiting: 1 });
    expect(faults).toEqual([expect.objectContaining({ where: 'job', jobId: id })]);
    expect(setup.busy.has(id)).toBe(true);
    ignoring.open();
    await until(() => !setup.busy.has(id), 'the work given up to end', PASS_WAIT_MS);
    expect(written.has(id)).toBe(false);
  });

  test('a lead lost before the ends ends no run, though a stopping run has nothing in hand', async () => {
    const { setup, term, control, lead, startRun } = benchOf([countingKind(KIND).kind]);
    const running = await startRun(database.workspaceId);
    const stopping = await startRun(database.otherWorkspaceId);
    await control.stop(database.otherWorkspaceId);
    const looking = setup.queue;
    setup.queue = {
      ...looking,
      anyActive: async (filter) => {
        const isActive = await looking.anyActive(filter);
        lead.isLeading = false;
        return isActive;
      },
    };

    await pass(setup, term);

    expect(await stateOf(running)).toBe('running');
    expect(await stateOf(stopping)).toBe('stopping');
    expect(term.abort.signal.aborted).toBe(true);
  });

  test('a run paused after the pass read it is not ended, and that is no fault', async () => {
    const { setup, term, control, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const run = await startRun(database.workspaceId);
    setup.control = {
      ...control,
      live: async () => {
        const live = await control.live();
        await control.pause(database.workspaceId);
        return live;
      },
    };

    await pass(setup, term);

    expect(await stateOf(run)).toBe('paused');
    expect(faults).toEqual([]);
  });

  test('a run whose part of the pass failed is not ended in that pass', async () => {
    const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const run = await startRun(database.workspaceId);
    const error = new Error('the settings could not be read');
    setup.limits = () => Promise.reject(error);

    await pass(setup, term);

    expect(await stateOf(run)).toBe('running');
    expect(faults).toEqual([expect.objectContaining({ where: 'pass', cause: error })]);
    setup.limits = async () => ({});
    await pass(setup, term);
    expect(await stateOf(run)).toBe('ended');
  });

  test('a run that cannot be ended is a fault, and the next run is still ended', async () => {
    const { setup, term, control, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const failing = await startRun(database.workspaceId);
    const next = await startRun(database.otherWorkspaceId);
    const error = new Error('the report could not be written');
    setup.control = {
      ...control,
      end: (runId) => (runId === failing.id ? Promise.reject(error) : control.end(runId)),
    };

    await pass(setup, term);

    expect(await stateOf(failing)).toBe('running');
    expect(await stateOf(next)).toBe('ended');
    expect(faults).toEqual([
      expect.objectContaining({
        where: 'pass',
        cause: error,
        message: expect.stringContaining(`run ${failing.id} of workspace ${database.workspaceId}`),
      }),
    ]);
  });

  test('runs the control changes after it gave them do not change what the pass ends', async () => {
    const { setup, term, control, startRun } = benchOf([countingKind(KIND).kind]);
    const run = await startRun(database.workspaceId);
    let given: Run[] = [];
    setup.control = {
      ...control,
      live: async () => {
        given = await control.live();
        return given;
      },
    };
    setup.limits = async () => {
      for (const each of given) {
        each.state = 'paused';
      }
      given.length = 0;
      return {};
    };

    await pass(setup, term);

    expect(await stateOf(run)).toBe('ended');
  });
});
