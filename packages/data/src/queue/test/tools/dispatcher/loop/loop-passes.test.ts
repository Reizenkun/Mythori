import type { RunReport } from '@mythori/shared/types/runs.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { HubEvent } from '../../../../../events/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  claimOne,
  closeQueueDatabase,
  jobRow,
  openQueueDatabase,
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
import { gatedKind, LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

const KIND = 'check';
const JOBS = 20;
// A rest between passes no test outlives: a pass after the first comes only when asked for.
const ENDLESS_REST_MS = 600_000;
// The jobs a gate holds in hand at once; their role has as many places.
const HELD_JOBS = 10;
// How long a call of a pass may take before it is told, where a row holds one past it.
const CALL_LIMIT_MS = 300;
// A short drain limit, made to run out by a hand-back held at a gate, and a limit on a work after
// its abort under it. Both start at the loss of the lead.
const SHORT_DRAIN_MS = 300;
const SHORT_ABORT_LIMIT_MS = 50;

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

async function untilEnded(run: Run): Promise<void> {
  await until(
    async () => (await runRow(db, run.id)).state === 'ended',
    'the run to end',
    PASS_WAIT_MS,
  );
}

/** A kind of the junior role whose works count themselves in, wait at the gate, and are done. */
function heldKind(held: ReturnType<typeof gate>): { kind: JobKind; entered: () => number } {
  let entered = 0;
  const kind = kindOf(
    KIND,
    async () => {
      entered += 1;
      await held.pass();
      return { kind: 'done', write: async () => {} };
    },
    { role: 'junior' },
  );
  return { kind, entered: () => entered };
}

/** A kind of the junior role whose every work waits at the gate of its own job, then is done. */
function turnsKind(): {
  kind: JobKind;
  /** The gate of a job, made at the first asking: the test may open it before the work comes. */
  gateOf: (id: number) => ReturnType<typeof gate>;
  /** The ids whose works have begun, in order. */
  begun: number[];
  /** The ids whose works are under way. */
  atWork: Set<number>;
  /** The most works under way at once. */
  peak: () => number;
  /** How often each job's write was made. */
  written: Map<number, number>;
} {
  const gates = new Map<number, ReturnType<typeof gate>>();
  const begun: number[] = [];
  const atWork = new Set<number>();
  const written = new Map<number, number>();
  let peak = 0;
  const gateOf = (id: number): ReturnType<typeof gate> => {
    const made = gates.get(id) ?? gate();
    gates.set(id, made);
    return made;
  };
  const kind = kindOf(
    KIND,
    async (context) => {
      const { id } = context.claimed.job;
      begun.push(id);
      atWork.add(id);
      peak = Math.max(peak, atWork.size);
      try {
        await gateOf(id).pass();
      } finally {
        atWork.delete(id);
      }
      return {
        kind: 'done',
        write: async () => {
          written.set(id, (written.get(id) ?? 0) + 1);
        },
      };
    },
    { role: 'junior' },
  );
  return { kind, gateOf, begun, atWork, peak: () => peak, written };
}

/** A job of the kind left running by a worker that is gone; the queue must hold no other job. */
async function leftRunning(
  made: ReturnType<typeof loopBench>,
  scope: string,
  workspaceId = database.workspaceId,
): Promise<number> {
  const id = await made.queue.enqueue({ ...database.job(KIND, scope), workspaceId });
  expect((await claimOne(made.queue, 'dead')).job.id).toBe(id);
  return id;
}

/** The fleeting event of the type for a job of the kind, as the hub sends it. */
function jobEvent(
  type: 'job.started' | 'job.ended',
  id: number,
  scope: string,
  workspaceId = database.workspaceId,
): HubEvent {
  const payload = { id, kind: KIND, scope };
  const createdAt: number = expect.any(Number);
  return { id: null, workspaceId, channel: 'work', type, payload, createdAt };
}

describe('the loop passes', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test("a started run's jobs are each written once, the run ends with its report, and the loop still leads", async () => {
    const { kind, written } = countingKind(KIND);
    const made = benchOf([kind]);
    const ids = await enqueueMany(made, JOBS);
    const run = await made.startRun(database.workspaceId);
    const loop = made.start();

    await untilEnded(run);

    for (const id of ids) {
      expect(await jobRow(db, id)).toMatchObject({ status: 'done', runId: run.id });
      expect(written.get(id)).toBe(1);
    }
    const { report } = (await runRow(db, run.id)) as { report: RunReport };
    expect(report).toMatchObject({ jobs: JOBS, done: JOBS });
    expect(loop.isLeading()).toBe(true);
    expect(made.faults).toEqual([]);
  });

  test('a job another worker left running, its lease still ahead, is returned before the first claim and done', async () => {
    const { kind, written } = countingKind(KIND);
    const made = benchOf([kind]);
    const id = await enqueue(made, 'scope-1');
    await claimOne(made.queue, 'dead');
    const run = await made.startRun(database.workspaceId);
    made.start();

    await untilEnded(run);

    expect(made.claims).toEqual([id]);
    // The return gave back the dead worker's attempt: the loop's claim is the first counted.
    expect(await jobRow(db, id)).toMatchObject({ status: 'done', attempts: 1 });
    const attempts = await attemptRows(db);
    expect(attempts.map((attempt) => [attempt.worker, attempt.status])).toEqual([
      ['dead', 'discarded'],
      ['loop-1', 'ok'],
    ]);
    expect(written.get(id)).toBe(1);
  });

  test('one nudge makes exactly one more pass', async () => {
    const made = benchOf([countingKind(KIND).kind], { timing: { lookAgainMs: ENDLESS_REST_MS } });
    const loop = made.start();
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);
    const before = await made.standing(made.passes, 'the passes to stand still');

    loop.nudge();
    await until(() => made.passes() > before, 'the nudged pass', PASS_WAIT_MS);

    expect(await made.standing(made.passes, 'the passes to stand still')).toBe(before + 1);
  });

  test("with one place, three jobs are all done: a job's end asks for the next pass", async () => {
    const { kind, written } = countingKind(KIND, undefined, { role: 'junior' });
    const made = benchOf([kind], {
      timing: { lookAgainMs: ENDLESS_REST_MS },
      limits: async () => ({ junior: 1 }),
    });
    const ids = await enqueueMany(made, 3);
    const run = await made.startRun(database.workspaceId);
    made.start();

    await untilEnded(run);

    for (const id of ids) {
      expect(written.get(id)).toBe(1);
    }
  });

  test('with two places and five jobs, each place a job leaves is taken by the next job while the other still works', async () => {
    const { kind, gateOf, begun, atWork, peak, written } = turnsKind();
    // The rest between passes is longer than every wait here and than the test: only a job's end
    // can have asked for a pass after the first.
    const made = benchOf([kind], {
      timing: { lookAgainMs: ENDLESS_REST_MS },
      limits: async () => ({ junior: 2 }),
    });
    let ids: number[] = [];
    let run: Run;
    try {
      ids = await enqueueMany(made, 5);
      run = await made.startRun(database.workspaceId);
      made.start();
      await until(() => begun.length === 2, 'the first two jobs to begin', PASS_WAIT_MS);
      expect([...atWork]).toEqual(ids.slice(0, 2));

      for (const [round, left] of ids.slice(0, 3).entries()) {
        gateOf(left).open();
        await until(
          () => begun.length === 3 + round,
          `the place job ${left} left to be taken`,
          PASS_WAIT_MS,
        );
        expect(begun).toEqual(ids.slice(0, 3 + round));
        expect([...atWork]).toEqual(ids.slice(round + 1, round + 3));
        expect(peak()).toBe(2);
        const rows = await Promise.all(ids.slice(round).map((id) => jobRow(db, id)));
        const statuses = ['done', 'running', 'running', 'queued', 'queued'].slice(0, 5 - round);
        expect(rows.map((row) => row.status)).toEqual(statuses);
      }
    } finally {
      // Every job's gate, begun or not: a work that begins from here on passes at once.
      for (const id of ids) {
        gateOf(id).open();
      }
    }
    await untilEnded(run);

    for (const id of ids) {
      expect(written.get(id)).toBe(1);
    }
    expect(made.faults).toEqual([]);
    expect(peak()).toBe(2);
  });

  test('a job enqueued while the loop rests is claimed after a nudge', async () => {
    const held = gate();
    const { kind } = countingKind(KIND, held);
    const made = benchOf([kind], { timing: { lookAgainMs: ENDLESS_REST_MS } });
    const first = await enqueue(made, 'scope-1');
    const run = await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      await until(() => made.claims.includes(first), 'the first job to be claimed', PASS_WAIT_MS);
      // The pass's last claim found nothing: after it the pass asks the database nothing more.
      await until(
        () => made.claims.includes(first) && made.nones() >= 1,
        "the first pass's last claim to find nothing",
        PASS_WAIT_MS,
      );
      const second = await enqueue(made, 'scope-2');
      await made.roundTrips();
      expect(made.claims).not.toContain(second);

      loop.nudge();

      await until(() => made.claims.includes(second), 'the second job to be claimed', PASS_WAIT_MS);
    } finally {
      held.open();
    }
    await untilEnded(run);
  });

  test('ten jobs held in hand ask for no pass', async () => {
    const held = gate();
    const { kind, entered } = heldKind(held);
    const made = benchOf([kind], {
      timing: { lookAgainMs: ENDLESS_REST_MS },
      limits: async () => ({ junior: HELD_JOBS }),
    });
    await enqueueMany(made, HELD_JOBS);
    await made.startRun(database.workspaceId);
    made.start();
    try {
      await until(() => entered() === HELD_JOBS, 'every job to come to the gate', PASS_WAIT_MS);
      const passes = await made.standing(made.passes, 'the passes to stand still');

      await made.roundTrips();

      expect(made.passes()).toBe(passes);
    } finally {
      held.open();
    }
  });

  test('a setup changed after the start changes nothing the loop does', async () => {
    // The kind has a role: for a kind with none no pass asks which roles wait.
    const { kind, written } = countingKind(KIND, undefined, { role: 'junior' });
    const made = benchOf([kind]);
    const id = await enqueue(made, 'scope-1');
    const run = await made.startRun(database.workspaceId);
    made.start();
    const [setup] = made.setups;
    if (setup === undefined) {
      throw new Error('the bench kept no setup');
    }

    setup.worker = 'changed';
    setup.limits = () => Promise.reject(new Error('the limits were changed after the start'));
    setup.waiting = () => Promise.reject(new Error('the roles were changed after the start'));
    await untilEnded(run);

    expect(written.get(id)).toBe(1);
    const attempts = await attemptRows(db);
    expect(attempts.map((attempt) => attempt.worker)).toEqual(['loop-1']);
    expect(made.faults).toEqual([]);
  });

  test('a read of the live runs past its limit is told once, and holds the pass and not the lead', async () => {
    // No run is started: each pass makes one call, the read of the live runs. The bench's short
    // rest stays, so that a pass follows the held one by itself.
    const made = benchOf([countingKind(KIND).kind], { timing: { callLimitMs: CALL_LIMIT_MS } });
    const live = made.holdLive();
    const loop = made.start();
    const told =
      `the read of the live runs has not answered for ${CALL_LIMIT_MS} ms: ` +
      'the pass waits for it';

    await until(
      () => made.faults.some((fault) => fault.message === told),
      'the held read to be told',
      PASS_WAIT_MS,
    );

    expect(made.faults).toEqual([{ where: 'pass', message: told }]);
    expect(loop.isLeading()).toBe(true);
    expect(live.isEntered()).toBe(true);
    expect(made.passes()).toBe(1);
    live.open();
    // The faults are not read after this: an honest read slower than the limit may be told too.
    await until(() => made.passes() >= 2, 'the pass after the held one', PASS_WAIT_MS);
  });
});

describe('a job left running that the loop returns', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('is told to have left work before its new run starts', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const id = await leftRunning(made, 'scope-1');
    const run = await made.startRun(database.workspaceId);
    const heard: HubEvent[] = [];
    made.hub.subscribe((event) => heard.push(event));
    made.start();

    await untilEnded(run);

    expect(heard.filter((event) => event.type.startsWith('job.'))).toEqual([
      jobEvent('job.ended', id, 'scope-1'),
      jobEvent('job.started', id, 'scope-1'),
      jobEvent('job.ended', id, 'scope-1'),
    ]);
    expect(made.faults).toEqual([]);
  });

  test("is told to its own workspace, beside another workspace's", async () => {
    const { otherWorkspaceId } = database;
    const made = benchOf([countingKind(KIND).kind]);
    const own = await leftRunning(made, 'scope-1');
    const other = await leftRunning(made, 'scope-2', otherWorkspaceId);
    const loop = made.start();

    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    // No run is started: nothing but the return tells of a job.
    expect(made.heard).toEqual([
      jobEvent('job.ended', own, 'scope-1'),
      jobEvent('job.ended', other, 'scope-2', otherWorkspaceId),
    ]);
  });

  test('is told alone when the same return leaves out a job this program still works', async () => {
    const held = gate();
    const { kind, entered } = gatedKind(KIND, held);
    const made = benchOf([kind], {
      timing: {
        drainLimitMs: SHORT_DRAIN_MS,
        abortLimitMs: SHORT_ABORT_LIMIT_MS,
        lookAgainMs: ENDLESS_REST_MS,
      },
    });
    const handBack = made.holdHandBack();
    const busy = await enqueue(made, 'busy');
    await made.startRun(database.workspaceId);
    const loop = made.start();
    try {
      // The pass's last claim found nothing: the job left running below is not the loop's to take.
      await until(
        () => entered() === 1 && made.nones() >= 1,
        'the job to start and its pass to claim no more',
        PASS_WAIT_MS,
      );
      const left = await leftRunning(made, 'left');
      expect(made.returns()).toBe(1);

      made.loseLead('the session ended');
      await until(
        () => made.returns() === 2 && loop.isLeading(),
        'the loop to lead again',
        PASS_WAIT_MS,
      );

      // The busy job's own end waits for its hand-back, which the gate still holds.
      expect(await jobRow(db, busy)).toMatchObject({ status: 'running' });
      const ended = made.heard.filter((event) => event.type === 'job.ended');
      expect(ended).toEqual([jobEvent('job.ended', left, 'left')]);
    } finally {
      handBack.open();
      held.open();
    }
  });

  test('is not there when nothing was left running: the loop takes the lead and sends no event', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    await enqueue(made, 'scope-1');
    const loop = made.start();

    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    expect(made.returns()).toBe(1);
    expect(made.heard).toEqual([]);
  });

  test('is a fault of the events when it cannot be told: the next job is still told, the loop leads, and both are done', async () => {
    const { kind, written } = countingKind(KIND);
    const made = benchOf([kind]);
    const first = await leftRunning(made, 'scope-1');
    const second = await leftRunning(made, 'scope-2');
    const run = await made.startRun(database.workspaceId);
    const error = new Error('a listener broke');
    // Once: as a listener that throws after those before it have heard the event.
    const send = made.hub.transient.bind(made.hub);
    vi.spyOn(made.hub, 'transient').mockImplementationOnce((event) => {
      send(event);
      throw error;
    });
    const loop = made.start();

    await untilEnded(run);

    expect(made.faults).toEqual([
      {
        where: 'event',
        message: `job ${first} of kind ${KIND}, scope "scope-1": job.ended was not sent: a listener broke`,
        cause: error,
        jobId: first,
      },
    ]);
    const told = made.heard.filter((event) => event.type.startsWith('job.')).slice(0, 2);
    expect(told).toEqual([
      jobEvent('job.ended', first, 'scope-1'),
      jobEvent('job.ended', second, 'scope-2'),
    ]);
    expect(loop.isLeading()).toBe(true);
    // By job: both are worked at once, so either may be done first.
    expect(written.size).toBe(2);
    expect([written.get(first), written.get(second)]).toEqual([1, 1]);
  });
});
