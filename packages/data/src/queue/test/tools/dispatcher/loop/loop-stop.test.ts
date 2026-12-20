import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { takenConnections } from '../../../../../database/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { aborted } from '../../../../tools/dispatcher/waits.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, jobRow, openQueueDatabase } from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  gate,
  kindOf,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  runRow,
  until,
} from '../work-bench.ts';
import { loopBench } from './loop-bench.ts';

const KIND = 'check';
// A rest between passes no test outlives: a pass after the first comes only when asked for.
const ENDLESS_REST_MS = 600_000;
// A short drain limit, made to run out by a hand-back held at a gate. It starts when the loop sees
// its stop, after the test's first reading.
const SHORT_DRAIN_MS = 300;
// A Node timer fires up to 2 ms early by the clock on Linux: the least time a short limit takes.
const TIMER_EARLY_MS = 5;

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
});

// Every loop stops, and every job's run ends, before the next test empties the tables.
afterEach(async () => {
  await bench?.stopAll();
  bench = undefined;
}, PASS_TEST_TIMEOUT_MS);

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

/** The lead the test takes for itself; throws when it is not free. */
async function takenLead(made: ReturnType<typeof loopBench>): Promise<LeadLock> {
  const lead = await made.queue.takeLead(() => {});
  if (lead === null) {
    throw new Error('the lead was not free');
  }
  return lead;
}

/**
 * A kind of the junior role whose works count themselves in and wait for the gate or their abort,
 * whichever comes first: aborted, a work throws its abort; let through, it is done with a write
 * that counts its job in `written`.
 */
function gatedKind(held: ReturnType<typeof gate>): {
  kind: JobKind;
  entered: () => number;
  written: Map<number, number>;
} {
  let entered = 0;
  const written = new Map<number, number>();
  const kind = kindOf(
    KIND,
    async (context) => {
      entered += 1;
      await Promise.race([held.pass(), aborted(context.signal)]);
      context.signal.throwIfAborted();
      const { id } = context.claimed.job;
      return {
        kind: 'done',
        write: async () => {
          written.set(id, (written.get(id) ?? 0) + 1);
        },
      };
    },
    { role: 'junior' },
  );
  return { kind, entered: () => entered, written };
}

describe('the loop stops', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('with nothing in hand it gives the lead and its connection up, and a nudge makes no pass', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const loop = made.start();
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    await loop.stop();

    expect(loop.isLeading()).toBe(false);
    const lead = await takenLead(made);
    await lead.release();
    expect(takenConnections(db)).toBe(0);
    const passes = made.passes();
    loop.nudge();
    await made.roundTrips();
    expect(made.passes()).toBe(passes);
  });

  test('jobs in hand that honour the abort are handed back, and the run still runs', async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(held);
    const made = benchOf([kind], { limits: async () => ({ junior: 3 }) });
    const ids = await enqueueMany(made, 3);
    const run = await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 3, 'every job to start', PASS_WAIT_MS);

      await loop.stop();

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

  test('a hand-back held past the drain limit is a fault of the stop, and the lead is free after it', async () => {
    const held = gate();
    const { kind, entered } = gatedKind(held);
    const made = benchOf([kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
    });
    const handBack = made.holdHandBack();
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 1, 'the job to start', PASS_WAIT_MS);

      const before = performance.now();
      await loop.stop();
      const after = performance.now();

      expect(after - before).toBeGreaterThanOrEqual(SHORT_DRAIN_MS - TIMER_EARLY_MS);
      expect(handBack.isEntered()).toBe(true);
      const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the stop: ${id}`;
      expect(made.faults.filter((fault) => fault.where === 'stop')).toEqual([
        { where: 'stop', message: expect.stringContaining(message) },
      ]);
      const lead = await takenLead(made);
      await lead.release();
    } finally {
      handBack.open();
      held.open();
    }
  });

  test('a stop while a lost lead drains leaves the fault of the drain to the lost lead', async () => {
    const held = gate();
    const { kind, entered } = gatedKind(held);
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
    const lead = await takenLead(made);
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

  test('a second loop started after the stop does the jobs left, each once', async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(held);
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
