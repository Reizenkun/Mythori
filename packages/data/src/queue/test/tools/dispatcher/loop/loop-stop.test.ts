import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { takenConnections } from '../../../../../database/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { STOP_MARGIN_MS } from '../../../../tools/dispatcher/timing.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  claimOne,
  closeQueueDatabase,
  jobRow,
  openQueueDatabase,
} from '../../../queue-database.ts';
import { countingKind, emptyWork, gate, PASS_WAIT_MS, runRow, until } from '../work-bench.ts';
import { gatedKind, LOOP_TEST_TIMEOUT_MS, loopBench, takenLead } from './loop-bench.ts';

const KIND = 'check';
// A rest between passes no test outlives: a pass after the first comes only when asked for.
const ENDLESS_REST_MS = 600_000;
// A short drain limit, made to run out by a hand-back held at a gate. It starts when the loop sees
// its stop, after the test's first reading.
const SHORT_DRAIN_MS = 300;
// A Node timer fires up to 2 ms early by the clock on Linux: the least time a short limit takes.
const TIMER_EARLY_MS = 5;
// The longest wait for a stop that waits for the loop's end and then for its own release of the
// lead: the short drain limit, the margin twice, and the usual wait for a state.
const STOP_TWICE_WAIT_MS = SHORT_DRAIN_MS + 2 * STOP_MARGIN_MS + PASS_WAIT_MS;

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

function benchOf(
  kinds: readonly JobKind[],
  more?: Parameters<typeof loopBench>[2],
): ReturnType<typeof loopBench> {
  bench = loopBench(database, kinds, more);
  return bench;
}

async function enqueue(made: ReturnType<typeof loopBench>, scope: string): Promise<number> {
  return await made.queue.enqueue(database.job(KIND, scope));
}

async function enqueueMany(made: ReturnType<typeof loopBench>, count: number): Promise<number[]> {
  const ids: number[] = [];
  for (let scope = 0; scope < count; scope += 1) {
    ids.push(await enqueue(made, `scope-${scope}`));
  }
  return ids;
}

async function stateOf(run: Run): Promise<Run['state']> {
  return (await runRow(db, run.id)).state;
}

describe('the loop stops', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('with nothing in hand it gives the lead and its connection up, and a nudge makes no pass', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const loop = made.start();
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    await loop.stop();

    expect(loop.isLeading()).toBe(false);
    const lead = await takenLead(made.queue);
    await lead.release();
    expect(takenConnections(db)).toBe(0);
    const passes = made.passes();
    loop.nudge();
    await made.roundTrips();
    expect(made.passes()).toBe(passes);
  });

  test('jobs in hand that honour the abort are handed back, and the run still runs', async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(KIND, held);
    const made = benchOf([kind], { limits: async () => ({ junior: 3 }) });
    const ids = await enqueueMany(made, 3);
    const run = await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 3, 'every job to start', PASS_WAIT_MS);

      await loop.stop();

      expect(loop.inHand()).toEqual([]);
      for (const id of ids) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts: 0 });
      }
      expect(written.size).toBe(0);
      expect(await stateOf(run)).toBe('running');
      expect(made.faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test('a job whose work ignores the abort is given up and handed back, and the stop is no fault', async () => {
    const held = gate();
    const { kind } = countingKind(KIND, held);
    const made = benchOf([kind], { timing: { abortLimitMs: 100 } });
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => held.isEntered(), 'the work to come to its gate', PASS_WAIT_MS);

      await loop.stop();

      expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
      expect(made.faults.filter((fault) => fault.where === 'stop')).toEqual([]);
    } finally {
      held.open();
    }
  });

  test('a hand-back held past the drain limit is a fault of the stop, the job stays in hand, and the lead is free after it', async () => {
    const held = gate();
    const { kind, entered } = gatedKind(KIND, held);
    const made = benchOf([kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
    });
    const handBack = made.holdHandBack();
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 1, 'the job to start', PASS_WAIT_MS);
      expect(loop.inHand()).toEqual([id]);

      const before = performance.now();
      await loop.stop();
      const after = performance.now();

      expect(after - before).toBeGreaterThanOrEqual(SHORT_DRAIN_MS - TIMER_EARLY_MS);
      expect(handBack.isEntered()).toBe(true);
      expect(loop.inHand()).toEqual([id]);
      const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the stop: ${id}`;
      expect(made.faults.filter((fault) => fault.where === 'stop')).toEqual([
        { where: 'stop', message: expect.stringContaining(message) },
      ]);
      const lead = await takenLead(made.queue);
      await lead.release();

      handBack.open();
      await until(() => loop.inHand().length === 0, 'the held run to end', PASS_WAIT_MS);
    } finally {
      handBack.open();
      held.open();
    }
  });

  test('a stop past its limit while the return waits gives the lead up, and that return then returns nothing', async () => {
    // The short drain limit keeps the stop's own limit, the drain limit and its margin, short.
    const made = benchOf([countingKind(KIND).kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
    });
    const id = await enqueue(made, 'scope-1');
    await claimOne(made.queue, 'dead');
    const returning = made.holdReturn();
    const loop = made.start();
    const taken: LeadLock[] = [];
    try {
      await until(() => returning.isEntered(), 'the return to come to its gate', PASS_WAIT_MS);

      await loop.stop();

      const limitMs = SHORT_DRAIN_MS + STOP_MARGIN_MS;
      const stopped = `the loop had not ended ${limitMs} ms after its stop: it was returning the jobs left running`;
      expect(made.faults).toEqual([{ where: 'stop', message: stopped }]);
      taken.push(await takenLead(made.queue));

      returning.open();
      await until(() => made.faults.length === 2, 'the return to fail', PASS_WAIT_MS);

      expect(made.faults).toEqual([
        { where: 'stop', message: stopped },
        {
          where: 'lead',
          message: 'the jobs left running could not be returned to the queue: the lead is not held',
          cause: expect.any(Error),
        },
      ]);
      expect(await jobRow(db, id)).toMatchObject({ status: 'running', attempts: 1 });
      const attempts = await attemptRows(db);
      expect(attempts.map((attempt) => [attempt.worker, attempt.status])).toEqual([
        ['dead', 'running'],
      ]);
    } finally {
      returning.open();
      await Promise.all(taken.map((lead) => lead.release()));
    }
  });

  test('a stop while a lost lead drains leaves the fault of the drain to the lost lead', async () => {
    const held = gate();
    const { kind, entered } = gatedKind(KIND, held);
    const made = benchOf([kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
    });
    const handBack = made.holdHandBack();
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 1, 'the job to start', PASS_WAIT_MS);
      made.loseLead('the session ended');
      // The hand-back is entered in the turn of the loss, before any timer fires: the poll that
      // sees it fires before the drain's longer timer, so the stop comes while the drain waits.
      await until(() => handBack.isEntered(), 'the job to be handed back', PASS_WAIT_MS);

      await loop.stop();

      const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the lead was lost: ${id}`;
      expect(made.faults).toEqual([
        { where: 'lead', message: 'the lead of the queue was lost: the session ended' },
        { where: 'lead', message: expect.stringContaining(message) },
      ]);
    } finally {
      handBack.open();
      held.open();
    }
  });

  test("a second stop returns the first one's promise", async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const loop = made.start();
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    const first = loop.stop();

    expect(loop.stop()).toBe(first);
    await first;
  });

  test('a stop while another session leads ends the tries at the lead', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const lead = await takenLead(made.queue);
    try {
      const loop = made.start();
      await until(() => made.takes() > 1, 'a second try at the lead', PASS_WAIT_MS);

      await loop.stop();

      const takes = made.takes();
      loop.nudge();
      await made.roundTrips();
      expect(made.takes()).toBe(takes);
      expect(loop.isLeading()).toBe(false);
    } finally {
      await lead.release();
    }
  });

  test('a stop while a pass waits for the live runs ends after it, with nothing claimed', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const live = made.holdLive();
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => live.isEntered(), 'a pass to ask for the live runs', PASS_WAIT_MS);
      let isStopped = false;
      const stopping = loop.stop().then(() => {
        isStopped = true;
      });
      await made.roundTrips();
      expect(isStopped).toBe(false);

      live.open();
      await stopping;

      expect(made.claims).toEqual([]);
      expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
    } finally {
      live.open();
    }
  });

  test('a stop whose own release of the lead does not end waits for it no longer than the margin', async () => {
    const made = benchOf([countingKind(KIND).kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50 },
    });
    const release = made.holdRelease();
    const returning = made.holdReturn();
    const loop = made.start();
    const taken: LeadLock[] = [];
    try {
      await until(() => returning.isEntered(), 'the loop to return the jobs left', PASS_WAIT_MS);
      let isStopped = false;
      const stopping = loop.stop().then(() => {
        isStopped = true;
      });

      await until(() => isStopped, 'the stop to resolve', STOP_TWICE_WAIT_MS);
      await stopping;

      // The stop's release of the lead waits at its gate, which is still closed.
      expect(release.isEntered()).toBe(true);
      const limitMs = SHORT_DRAIN_MS + STOP_MARGIN_MS;
      const doing = 'it was returning the jobs left running';
      const faults = [
        { where: 'stop', message: `the loop had not ended ${limitMs} ms after its stop: ${doing}` },
        {
          where: 'stop',
          message: `the lead had not been given up ${STOP_MARGIN_MS} ms after the stop's limit`,
        },
      ];
      expect(made.faults).toEqual(faults);

      release.open();
      await until(
        async () => {
          const lead = await made.queue.takeLead(() => {});
          if (lead !== null) {
            taken.push(lead);
          }
          return lead !== null;
        },
        'the lead to be free',
        PASS_WAIT_MS,
      );
      // The return runs in the lead's session: once the lead is given up it returns nothing, and
      // the loop, its return failed, asks the database nothing more and ends.
      returning.open();
      await until(() => made.faults.length > faults.length, 'the return to fail', PASS_WAIT_MS);

      expect(made.faults).toEqual([
        ...faults,
        {
          where: 'lead',
          message: 'the jobs left running could not be returned to the queue: the lead is not held',
          cause: expect.any(Error),
        },
      ]);
      expect(made.returns()).toBe(0);
    } finally {
      await Promise.all(taken.map((lead) => lead.release()));
    }
  });

  test('a second loop started after the stop does the jobs left, each once', async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(KIND, held);
    const made = benchOf([kind]);
    const ids = await enqueueMany(made, 5);
    const run = await made.startRun(database.workspaceId);
    const first = made.start();
    try {
      await until(() => entered() === 2, 'two jobs to start', PASS_WAIT_MS);
      await first.stop();
      expect(written.size).toBe(0);
      held.open();

      made.start();
      await until(async () => (await stateOf(run)) === 'ended', 'the run to end', PASS_WAIT_MS);

      for (const id of ids) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'done' });
        expect(written.get(id)).toBe(1);
      }
    } finally {
      held.open();
    }
  });
});
