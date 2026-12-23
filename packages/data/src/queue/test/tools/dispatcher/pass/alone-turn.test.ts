import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { aloneTurn } from '../../../../tools/dispatcher/pass/alone-turn.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { Term } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { JobFilter, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  closeQueueDatabase,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from '../../../queue-database.ts';
import {
  callsOf,
  countingKind,
  emptyWork,
  gate,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  runRow,
  standInQueue,
  until,
  waitOf,
} from '../work-bench.ts';

const KIND = 'check';
// The places of a kind with no role in one workspace.
const PLACES = 2;

let database: QueueDatabase;
let db: Database;
// The queue the tests add their jobs through.
let queue: Queue;
let bench: ReturnType<typeof passBench> | undefined;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyWork(db);
}, TEST_ROWS_TIMEOUT_MS);

// The jobs' runs are waited for before the next test empties the tables.
afterEach(async () => {
  await bench?.settle();
  bench = undefined;
}, PASS_TEST_TIMEOUT_MS);

function benchOf(kinds: readonly JobKind[]): ReturnType<typeof passBench> {
  bench = passBench(database, kinds);
  return bench;
}

async function enqueue(
  scope: string,
  workspaceId = database.workspaceId,
  kind = KIND,
): Promise<number> {
  return await queue.enqueue({ ...database.job(kind, scope), workspaceId });
}

/** A queued job of the scope, of KIND unless another is given, whose worker died so many times. */
async function enqueueAfter(scope: string, workerDeaths: number, kind = KIND): Promise<number> {
  const id = await enqueue(scope, database.workspaceId, kind);
  await db.update(jobs).set({ workerDeaths }).where(eq(jobs.id, id));
  return id;
}

/** The ids the claims gave, in order, without the claims that found none. */
function taken(claims: readonly (number | null)[]): number[] {
  return claims.filter((id) => id !== null);
}

/** The kinds each look and each claim of the bench's queue names from now on, in order. */
function kindsAsked({ setup }: ReturnType<typeof passBench>): {
  looks: JobFilter['kinds'][];
  claims: JobFilter['kinds'][];
} {
  const asked: ReturnType<typeof kindsAsked> = { looks: [], claims: [] };
  const { anyClaimable, claim } = setup.queue;
  setup.queue = {
    ...setup.queue,
    anyClaimable: (filter) => {
      asked.looks.push(filter.kinds);
      return anyClaimable(filter);
    },
    claim: (worker, filter, leaseMs, runId) => {
      asked.claims.push(filter.kinds);
      return claim(worker, filter, leaseMs, runId);
    },
  };
  return asked;
}

/** The ends of the jobs in hand now: read before a gate opens, so that none is missed. */
function endsOf(term: Term): Promise<unknown> {
  return Promise.all([...term.inHand.values()]);
}

const byId = (first: number, second: number): number => first - second;

describe('a job that must run alone', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('a job at two deaths is claimed alone, and the others only after its end', async () => {
    const held = gate();
    try {
      const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND, held).kind]);
      const ordinary = [await enqueue('first'), await enqueue('second')];
      const alone = await enqueueAfter('alone', 2);
      ordinary.push(await enqueue('third'));
      await startRun(database.workspaceId);

      await pass(setup, term);
      await until(held.isEntered, 'the job at two deaths to start', PASS_WAIT_MS);
      expect(claims).toEqual([alone]);
      await pass(setup, term);
      await pass(setup, term);
      expect(claims).toEqual([alone]);

      const ended = endsOf(term);
      held.open();
      await ended;
      await pass(setup, term);
      const after = taken(claims).slice(1);
      expect(after.length).toBeGreaterThanOrEqual(PLACES);
      expect(ordinary).toEqual(expect.arrayContaining(after));
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test('a job at three deaths waits for the jobs in hand, and is then claimed alone', async () => {
    const held = gate();
    try {
      const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND, held).kind]);
      const first = await enqueue('first');
      await startRun(database.workspaceId);
      await pass(setup, term);
      await until(held.isEntered, 'the first job to start', PASS_WAIT_MS);
      expect(taken(claims)).toEqual([first]);
      const alone = await enqueueAfter('alone', 3);
      await enqueue('second');
      await enqueue('third');
      const before = claims.length;

      await pass(setup, term);
      await pass(setup, term);
      expect(claims).toHaveLength(before);

      const ended = endsOf(term);
      held.open();
      await ended;
      await pass(setup, term);
      expect(claims.slice(before)).toEqual([alone]);
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test("a job at two deaths in one workspace holds every claim of the other's until its end", async () => {
    const held = gate();
    try {
      const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND, held).kind]);
      const other = database.otherWorkspaceId;
      const others = [await enqueue('first', other), await enqueue('second', other)];
      const alone = await enqueueAfter('alone', 2);
      // The other workspace's run is the older: its look comes first and finds nothing.
      await startRun(other);
      await startRun(database.workspaceId);

      await pass(setup, term);
      await until(held.isEntered, 'the job at two deaths to start', PASS_WAIT_MS);
      await pass(setup, term);
      expect(claims).toEqual([alone]);

      const ended = endsOf(term);
      held.open();
      await ended;
      await pass(setup, term);
      expect(taken(claims).slice(1).toSorted(byId)).toEqual(others);
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test("a paused run's job at two deaths does not hold the claims of a running run", async () => {
    const { setup, term, control, claims, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const other = database.otherWorkspaceId;
    const alone = await enqueueAfter('alone', 2);
    const others = [await enqueue('first', other), await enqueue('second', other)];
    await startRun(database.workspaceId);
    await control.pause(database.workspaceId);
    await startRun(other);

    await pass(setup, term);

    expect(taken(claims).toSorted(byId)).toEqual(others);
    expect((await jobRow(db, alone)).status).toBe('queued');
    expect(faults).toEqual([]);
  });

  test('a job at two deaths that this program still has a work for does not hold the claims', async () => {
    const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const alone = await enqueueAfter('alone', 2);
    const ordinary = [await enqueue('first'), await enqueue('second')];
    await startRun(database.workspaceId);
    setup.busy.add(alone);
    try {
      await pass(setup, term);
    } finally {
      setup.busy.delete(alone);
    }

    expect(taken(claims).toSorted(byId)).toEqual(ordinary);
    expect((await jobRow(db, alone)).status).toBe('queued');
    expect(faults).toEqual([]);
  });

  test('a job at four deaths first in order is claimed alone and failed, its work never called', async () => {
    const { kind, written } = countingKind(KIND);
    const { setup, term, claims, faults, startRun } = benchOf([kind]);
    const dying = await enqueueAfter('dying', 4);
    const ordinary = [await enqueue('first'), await enqueue('second')];
    await startRun(database.workspaceId);

    await pass(setup, term);
    await endsOf(term);

    expect(claims).toEqual([dying]);
    expect(written.has(dying)).toBe(false);
    expect(await jobRow(db, dying)).toMatchObject({ status: 'failed', errorClass: 'worker_died' });
    await pass(setup, term);
    expect(taken(claims).slice(1).toSorted(byId)).toEqual(ordinary);
    expect(faults).toEqual([]);
  });

  test('a job at two deaths under a live lease does not hold the claims; once its lease ran out it is claimed alone after the jobs in hand', async () => {
    const held = gate();
    try {
      const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND, held).kind]);
      const stray = await enqueueAfter('stray', 2);
      // Running under another worker's live lease: neither busy here nor in hand.
      const leaseUntil = new Date(Date.now() + LEASE_MS);
      await db
        .update(jobs)
        .set({ status: 'running', attemptId: randomUUID(), leaseUntil })
        .where(eq(jobs.id, stray));
      const ordinary = [await enqueue('first'), await enqueue('second')];
      await startRun(database.workspaceId);

      await pass(setup, term);
      expect(claims).toEqual(ordinary);

      const ranOut = new Date(Date.now() - LEASE_MS);
      await db.update(jobs).set({ leaseUntil: ranOut }).where(eq(jobs.id, stray));
      await pass(setup, term);
      expect(claims).toEqual(ordinary);

      const ended = endsOf(term);
      held.open();
      await ended;
      await pass(setup, term);
      expect(claims.slice(ordinary.length)).toEqual([stray]);
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test('a job that reaches two deaths after the look is not taken by the ordinary claims, and is claimed alone after them', async () => {
    const limitsHeld = gate();
    const held = gate();
    try {
      const { setup, term, claims, faults, startRun } = benchOf([countingKind(KIND, held).kind]);
      setup.limits = async () => {
        await limitsHeld.pass();
        return {};
      };
      const oldest = await enqueue('oldest');
      const others = [await enqueue('second'), await enqueue('third')];
      await startRun(database.workspaceId);

      const passing = pass(setup, term);
      await until(limitsHeld.isEntered, 'the pass to wait for the limits', PASS_WAIT_MS);
      await db.update(jobs).set({ workerDeaths: 2 }).where(eq(jobs.id, oldest));
      limitsHeld.open();
      await passing;
      expect(claims).toEqual(others);

      const ended = endsOf(term);
      held.open();
      await ended;
      await pass(setup, term);
      expect(claims.slice(others.length)).toEqual([oldest]);
      expect(faults).toEqual([]);
    } finally {
      limitsHeld.open();
      held.open();
    }
  });
});

describe('the turn of a job that must run alone, with a stand-in queue', {
  timeout: PASS_TEST_TIMEOUT_MS,
}, () => {
  test('a look that fails is a fault of its run: nothing is claimed, and the run is not ended in that pass', async () => {
    const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const error = new Error('the look could not be made');
    const { queue: standIn, calls } = standInQueue({
      anyClaimable: () => Promise.reject(error),
      anyActive: async () => false,
    });
    setup.queue = standIn;
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    const what = 'the look for a job that must run alone failed';
    const message = `run ${run.id} of workspace ${run.workspaceId}: ${what}: ${error.message}`;
    expect(faults).toEqual([{ where: 'pass', message, cause: error }]);
    expect(callsOf(calls, 'claim')).toEqual([]);
    expect((await runRow(db, run.id)).state).toBe('running');
  });

  test('a look that finds a job the claim then does not: no fault, and no other claim in that pass', async () => {
    const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const { queue: standIn, calls } = standInQueue({
      anyClaimable: async () => true,
      claim: async () => null,
      anyActive: async () => true,
    });
    setup.queue = standIn;
    await startRun(database.workspaceId);

    await pass(setup, term);

    expect(faults).toEqual([]);
    const claimed = callsOf(calls, 'claim');
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.args[1]).toMatchObject({ minWorkerDeaths: 2 });
    expect(term.inHand.size).toBe(0);
  });

  test('a claim of a job that must run alone that fails is a fault of its run, and no other claim follows', async () => {
    const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
    const error = new Error('the claim could not be made');
    const { queue: standIn, calls } = standInQueue({
      anyClaimable: async () => true,
      claim: () => Promise.reject(error),
      anyActive: async () => false,
    });
    setup.queue = standIn;
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    const message = `run ${run.id} of workspace ${run.workspaceId}: its turn to claim failed: ${error.message}`;
    expect(faults).toEqual([{ where: 'pass', message, cause: error }]);
    const claimed = callsOf(calls, 'claim');
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.args[1]).toMatchObject({ minWorkerDeaths: 2 });
    expect((await runRow(db, run.id)).state).toBe('running');
  });

  test('a term aborted while the first look is out looks at no later run, and writes no fault', async () => {
    const looked = gate();
    try {
      const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
      const { queue: standIn, calls } = standInQueue({
        anyClaimable: async () => {
          await looked.pass();
          return false;
        },
      });
      setup.queue = standIn;
      const first = await startRun(database.workspaceId);
      await startRun(database.otherWorkspaceId);

      const passing = pass(setup, term);
      await until(looked.isEntered, 'the first look to be out', PASS_WAIT_MS);
      term.abort.abort(new Error('the lead was lost'));
      looked.open();
      await passing;

      expect(calls.map((call) => call.operation)).toEqual(['anyClaimable']);
      expect(calls[0]?.args[0]).toMatchObject({ workspaceId: first.workspaceId });
      expect(faults).toEqual([]);
    } finally {
      looked.open();
    }
  });

  test('with no kind registered there is no look, no claim and no fault, and the ordinary claims may follow', async () => {
    const { setup, term, faults, startRun } = benchOf([]);
    const { queue: standIn, calls } = standInQueue({ anyClaimable: async () => true });
    setup.queue = standIn;
    const run = await startRun(database.workspaceId);
    const failures: unknown[] = [];

    const answer = await aloneTurn(setup, term, [run], {
      goesOn: () => true,
      onFailed: (...told) => failures.push(told),
    });

    expect(answer).toBe(true);
    expect(calls).toEqual([]);
    expect(failures).toEqual([]);
    expect(faults).toEqual([]);
  });

  test('looks at the runs given at the call, oldest first, though the caller empties its list meanwhile', async () => {
    const looked = gate();
    try {
      const { setup, term, startRun } = benchOf([countingKind(KIND).kind]);
      let looks = 0;
      const { queue: standIn, calls } = standInQueue({
        anyClaimable: async () => {
          looks += 1;
          if (looks === 1) {
            await looked.pass();
          }
          return false;
        },
      });
      setup.queue = standIn;
      const running = [
        await startRun(database.workspaceId),
        await startRun(database.otherWorkspaceId),
      ];
      const failures: unknown[] = [];

      const answering = aloneTurn(setup, term, running, {
        goesOn: () => true,
        onFailed: (...told) => failures.push(told),
      });
      await until(looked.isEntered, 'the first look to be out', PASS_WAIT_MS);
      running.length = 0;
      looked.open();

      expect(await answering).toBe(true);
      const looksAt = callsOf(calls, 'anyClaimable').map(
        (call) => (call.args[0] as JobFilter).workspaceId,
      );
      expect(looksAt).toEqual([database.workspaceId, database.otherWorkspaceId]);
      expect(failures).toEqual([]);
    } finally {
      looked.open();
    }
  });
});

describe('a job that must run alone while a model role waits', {
  timeout: PASS_TEST_TIMEOUT_MS,
}, () => {
  // A kind of the role that waits, and one of a role that does not.
  const waits = countingKind('waits', undefined, { role: 'junior' }).kind;
  const free = countingKind('free', undefined, { role: 'middle' }).kind;

  test("of two such jobs the look and the claim name only the free role's kinds, and its job is claimed", async () => {
    const made = benchOf([waits, free]);
    const { setup, term, claims, faults, startRun } = made;
    setup.waiting = async () => [waitOf('junior')];
    const asked = kindsAsked(made);
    const waiting = await enqueueAfter('alone', 2, 'waits');
    const alone = await enqueueAfter('alone', 2, 'free');
    await startRun(database.workspaceId);

    await pass(setup, term);

    expect(asked).toEqual({ looks: [['free']], claims: [['free']] });
    expect(claims).toEqual([alone]);
    expect(await jobRow(db, waiting)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(faults).toEqual([]);
  });

  test('one whose role waits is not looked for, and the ordinary claims may follow', async () => {
    const made = benchOf([waits, free]);
    const { setup, term, claims, faults, startRun } = made;
    setup.waiting = async () => [waitOf('junior')];
    const asked = kindsAsked(made);
    const waiting = await enqueueAfter('alone', 2, 'waits');
    const run = await startRun(database.workspaceId);
    const failures: unknown[] = [];

    const answer = await aloneTurn(setup, term, [run], {
      goesOn: () => true,
      onFailed: (...told) => failures.push(told),
    });

    expect(answer).toBe(true);
    expect(asked).toEqual({ looks: [['free']], claims: [] });
    expect(claims).toEqual([]);
    expect(await jobRow(db, waiting)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(failures).toEqual([]);
    expect(faults).toEqual([]);
  });

  test("with every kind's role waiting the run is not looked at, and the look of the next run is made", async () => {
    const { setup, term, startRun } = benchOf([waits, free]);
    const { queue: standIn, calls } = standInQueue();
    setup.queue = standIn;
    const first = await startRun(database.workspaceId);
    const second = await startRun(database.otherWorkspaceId);
    setup.waiting = async (workspaceId) =>
      workspaceId === first.workspaceId ? [waitOf('junior'), waitOf('middle')] : [];
    const on = { goesOn: () => true, onFailed: () => {} };

    expect(await aloneTurn(setup, term, [first], on)).toBe(true);
    expect(calls).toEqual([]);

    expect(await aloneTurn(setup, term, [first, second], on)).toBe(true);
    const looksAt = callsOf(calls, 'anyClaimable').map((call) => call.args[0]);
    expect(looksAt).toEqual([
      expect.objectContaining({ workspaceId: second.workspaceId, kinds: ['waits', 'free'] }),
    ]);
  });
});
