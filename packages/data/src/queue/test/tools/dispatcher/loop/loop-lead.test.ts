import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  jobRow,
  leadSession,
  openQueueDatabase,
  SERVER_ENDED,
} from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  gate,
  kindOf,
  PASS_WAIT_MS,
  runRow,
  until,
} from '../work-bench.ts';
import {
  BROKEN_LEAD,
  gatedKind,
  LOOP_TEST_TIMEOUT_MS,
  loopBench,
  takenLead,
} from './loop-bench.ts';

const KIND = 'check';
const JOBS = 20;
// A rest between passes no test outlives: a pass after the first comes only when asked for.
const ENDLESS_REST_MS = 600_000;
// A short drain limit, made to run out by a hand-back held at a gate. It starts when the loop sees
// the loss of its lead.
const SHORT_DRAIN_MS = 300;
// A short limit on a work after its abort, under the short drain limit. It starts at the loss of
// the lead, with the work held at its gate.
const SHORT_ABORT_LIMIT_MS = 100;
// The scope of the one job whose work a gate holds.
const HELD_SCOPE = 'held';
// A drain limit long enough that a stop asked once a failed cycle has written its fault comes
// within that cycle's wait for its jobs.
const STOP_WINDOW_DRAIN_MS = 2_000;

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

async function enqueueMany(
  made: ReturnType<typeof loopBench>,
  prefix: string,
  count: number,
): Promise<number[]> {
  const ids: number[] = [];
  for (let scope = 0; scope < count; scope += 1) {
    ids.push(await enqueue(made, `${prefix}-${scope}`));
  }
  return ids;
}

async function untilEnded(run: Run): Promise<void> {
  await until(
    async () => (await runRow(db, run.id)).state === 'ended',
    'the run to end',
    PASS_WAIT_MS,
  );
}

async function untilDone(id: number, what: string): Promise<void> {
  await until(async () => (await jobRow(db, id)).status === 'done', what, PASS_WAIT_MS);
}

/** Ends the session that holds the lead, as the server ends one; gives its process id. */
async function endLeadSession(): Promise<number> {
  const session = await leadSession(db);
  await db.execute(sql`select pg_terminate_backend(${session}::int)`);
  return session;
}

/** The workers of the attempts at the jobs, in the order they started. */
async function workersOf(ids: readonly number[]): Promise<string[]> {
  const attempts = await attemptRows(db);
  return attempts.filter((attempt) => ids.includes(attempt.jobId)).map((each) => each.worker);
}

/**
 * A kind whose work holds the job of HELD_SCOPE at the gate, which does not hear the abort; every
 * work is then done with a write that counts its job in `written`.
 */
function holdingKind(held: ReturnType<typeof gate>): {
  kind: JobKind;
  written: Map<number, number>;
} {
  const written = new Map<number, number>();
  const kind = kindOf(KIND, async (context) => {
    const { id, scope } = context.claimed.job;
    if (scope === HELD_SCOPE) {
      await held.pass();
    }
    return {
      kind: 'done',
      write: async () => {
        written.set(id, (written.get(id) ?? 0) + 1);
      },
    };
  });
  return { kind, written };
}

/**
 * A loop, with the drain limit given, whose cycle fails while it has a job in hand: the job's work
 * waits at the gate given and every hand-back at the bench's gate, then the lock of the lead
 * breaks and a pass is asked for. Open the work's gate in a finally; stopAll opens the other.
 */
async function failedWithJob(held: ReturnType<typeof gate>, drainLimitMs: number) {
  const { kind, entered, written } = gatedKind(KIND, held);
  const made = benchOf([kind], {
    timing: { drainLimitMs, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
  });
  const handBack = made.holdHandBack();
  const id = await enqueue(made, 'scope-1');
  await made.startRun(database.workspaceId);
  const loop = made.start();
  await until(() => entered() === 1, 'the job to start', PASS_WAIT_MS);
  made.breakLead();
  loop.nudge();
  return { made, loop, handBack, id, written };
}

/** The fault of a cycle that failed on a broken lock of the lead. */
const CYCLE_FAILED = {
  where: 'lead',
  message: `the loop's cycle failed: ${BROKEN_LEAD}`,
  cause: expect.any(Error),
};

describe('the lead of the loop', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('while another session leads the loop does not, and once that one gives the lead up the loop leads and does the job', async () => {
    const { kind, written } = countingKind(KIND);
    const made = benchOf([kind]);
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const lead = await takenLead(made.queue);
    const loop = made.start();
    try {
      const first = made.takes();
      await until(() => made.takes() >= first + 2, 'two more tries at the lead', PASS_WAIT_MS);

      expect(loop.isLeading()).toBe(false);
      expect(made.claims).toEqual([]);
      expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
    } finally {
      await lead.release();
    }
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);
    await untilDone(id, 'the job to be done');
    expect(written.get(id)).toBe(1);
  });

  test("the end of the lead's session is a fault in the server's words, its jobs hand themselves back, and a new session leads and does them", async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(KIND, held);
    const made = benchOf([kind]);
    const ids = await enqueueMany(made, 'scope', 2);
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 2, 'both jobs to start', PASS_WAIT_MS);
      const ended = await endLeadSession();
      await until(
        () => ids.every((id) => made.handBacks.includes(id)),
        'both jobs to be handed back',
        PASS_WAIT_MS,
      );

      held.open();
      await until(
        () => ids.every((id) => written.has(id)),
        'both jobs to be written',
        PASS_WAIT_MS,
      );

      expect(made.faults).toEqual([
        { where: 'lead', message: `the lead of the queue was lost: ${SERVER_ENDED}` },
      ]);
      expect(made.handBacks.toSorted((one, other) => one - other)).toEqual(ids);
      expect(loop.isLeading()).toBe(true);
      expect(await leadSession(db)).not.toBe(ended);
      for (const id of ids) {
        expect(written.get(id)).toBe(1);
      }
    } finally {
      held.open();
    }
  });

  test('a job whose work ignores the abort is not claimed in the next term until that work ends', async () => {
    const held = gate();
    const { kind, written } = countingKind(KIND, held);
    const made = benchOf([kind], {
      timing: { abortLimitMs: SHORT_ABORT_LIMIT_MS, lookAgainMs: ENDLESS_REST_MS },
    });
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => held.isEntered(), 'the work to come to its gate', PASS_WAIT_MS);
      await endLeadSession();
      await until(
        () => made.takes() >= 2 && loop.isLeading(),
        'the loop to lead again',
        PASS_WAIT_MS,
      );
      // The term drained before the lead was given up: the job's run, which hands it back, ended.
      expect(made.handBacks).toEqual([id]);
      const passes = await made.standing(made.passes, 'the passes to stand still');

      loop.nudge();
      await until(() => made.passes() >= passes + 1, 'a pass asked for', PASS_WAIT_MS);
      loop.nudge();
      await until(() => made.passes() >= passes + 2, 'a second pass asked for', PASS_WAIT_MS);
      await made.roundTrips();

      expect(made.claims).toEqual([id]);
    } finally {
      held.open();
    }
    await until(() => written.has(id), 'the job to be written', PASS_WAIT_MS);
    expect(made.claims).toEqual([id, id]);
    expect(written.get(id)).toBe(1);
  });

  test('a hand-back that outlasts the drain is a fault of the lost lead that names the job, which is claimed again once its run ends', async () => {
    const held = gate();
    const { kind, entered, written } = gatedKind(KIND, held);
    const made = benchOf([kind], {
      timing: { drainLimitMs: SHORT_DRAIN_MS, abortLimitMs: 50, lookAgainMs: ENDLESS_REST_MS },
    });
    const handBack = made.holdHandBack();
    const id = await enqueue(made, 'scope-1');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => entered() === 1, 'the job to start', PASS_WAIT_MS);
      await endLeadSession();
      await until(
        () => made.takes() >= 2 && loop.isLeading(),
        'the loop to lead again',
        PASS_WAIT_MS,
      );

      expect(loop.inHand()).toEqual([id]);
      const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the lead was lost: ${id}`;
      expect(made.faults).toEqual([
        { where: 'lead', message: `the lead of the queue was lost: ${SERVER_ENDED}` },
        { where: 'lead', message: expect.stringContaining(message) },
      ]);
      expect(made.claims).toEqual([id]);

      held.open();
      handBack.open();
      await until(() => written.has(id), 'the job to be written', PASS_WAIT_MS);

      expect(made.claims).toEqual([id, id]);
      expect(written.get(id)).toBe(1);
      // Left out of the next term's return: its own hand-back lands when the gate opens, the next
      // claim is its first, and no death of its worker is counted.
      await untilDone(id, 'the job to be done');
      expect(await jobRow(db, id)).toMatchObject({ status: 'done', attempts: 1, workerDeaths: 0 });
      // The return did not end the first attempt as discarded: its hand-back ended it.
      const attempts = (await attemptRows(db)).filter((attempt) => attempt.jobId === id);
      expect(attempts.map((attempt) => attempt.status)).toEqual(['ok', 'ok']);
      await until(() => loop.inHand().length === 0, 'every run to end', PASS_WAIT_MS);
    } finally {
      handBack.open();
      held.open();
    }
  });

  test('a cycle that fails waits for its jobs in hand no longer than the drain limit, names those left, and gives the lead up', async () => {
    const held = gate();
    try {
      const { made, loop, handBack, id, written } = await failedWithJob(held, SHORT_DRAIN_MS);
      await until(
        () => made.takes() >= 2 && loop.isLeading(),
        'the loop to lead again',
        PASS_WAIT_MS,
      );

      const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the cycle failed: ${id}`;
      expect(made.faults).toEqual([CYCLE_FAILED, { where: 'lead', message }]);
      expect(made.claims).toEqual([id]);

      held.open();
      handBack.open();
      await until(() => written.has(id), 'the job to be written', PASS_WAIT_MS);

      expect(made.claims).toEqual([id, id]);
      expect(written.get(id)).toBe(1);
    } finally {
      held.open();
    }
  });

  test('a stop asked while a failed cycle waits for its jobs leaves the fault to that cycle', async () => {
    const held = gate();
    try {
      const { made, loop, id } = await failedWithJob(held, STOP_WINDOW_DRAIN_MS);
      await until(() => made.faults.length === 1, 'the cycle to fail', PASS_WAIT_MS);
      await loop.stop();

      const message = `1 jobs were still in hand ${STOP_WINDOW_DRAIN_MS} ms after the cycle failed: ${id}`;
      expect(made.faults).toEqual([CYCLE_FAILED, { where: 'lead', message }]);
    } finally {
      held.open();
    }
  });

  test('a cycle that fails before it leads gives the lead up, and a later cycle leads', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    made.breakNextLead();
    const loop = made.start();

    await until(() => made.takes() >= 2 && loop.isLeading(), 'a later cycle to lead', PASS_WAIT_MS);

    expect(made.faults).toEqual([CYCLE_FAILED]);
  });

  test('of two loops on one database one leads and does every job, and after its stop the other leads', async () => {
    const { kind, written } = countingKind(KIND);
    const made = benchOf([kind]);
    const ids = await enqueueMany(made, 'scope', JOBS);
    const run = await made.startRun(database.workspaceId);
    const first = made.start();
    const second = made.start();
    await until(() => first.isLeading() || second.isLeading(), 'a loop to lead', PASS_WAIT_MS);
    const isFirstLeading = first.isLeading();
    const [leader, other] = isFirstLeading ? [first, second] : [second, first];
    const [leaderWorker, otherWorker] = isFirstLeading
      ? ['loop-1', 'loop-2']
      : ['loop-2', 'loop-1'];

    await untilEnded(run);

    expect(other.isLeading()).toBe(false);
    for (const id of ids) {
      expect(written.get(id)).toBe(1);
    }
    expect(new Set(await workersOf(ids))).toEqual(new Set([leaderWorker]));

    await leader.stop();
    await until(() => other.isLeading(), 'the other loop to lead', PASS_WAIT_MS);
    const later = await enqueueMany(made, 'later', 2);
    await untilEnded(await made.startRun(database.workspaceId));

    for (const id of later) {
      expect(written.get(id)).toBe(1);
    }
    expect(new Set(await workersOf(later))).toEqual(new Set([otherWorker]));
  });

  test('a job whose given-up work still runs stays out of the claims of a later term until that work ends', async () => {
    const held = gate();
    const { kind, written } = holdingKind(held);
    const made = benchOf([kind], { timing: { abortLimitMs: SHORT_ABORT_LIMIT_MS } });
    const first = await enqueue(made, HELD_SCOPE);
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => held.isEntered(), 'the first work to come to its gate', PASS_WAIT_MS);
      made.loseLead('the session ended');
      await until(
        () => made.handBacks.includes(first),
        'the first job to be handed back',
        PASS_WAIT_MS,
      );
      await until(
        () => made.takes() >= 2 && loop.isLeading(),
        'the loop to lead again',
        PASS_WAIT_MS,
      );
      const second = await enqueue(made, 'scope-second');
      await untilDone(second, 'the second job to be done');
      const passes = made.passes();
      await until(() => made.passes() >= passes + 2, 'two more passes', PASS_WAIT_MS);

      expect(made.claims).toEqual([first, second]);

      held.open();
      await untilDone(first, 'the first job to be done');

      expect(made.claims).toEqual([first, second, first]);
      expect(written.get(first)).toBe(1);
    } finally {
      held.open();
    }
  });
});
