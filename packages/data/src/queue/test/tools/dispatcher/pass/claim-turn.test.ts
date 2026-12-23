import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { RoleLimits } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from '../../../queue-database.ts';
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
// A short wait for the limits. It starts when the pass asks for them, from a provider that never
// answers, so nothing else runs inside it.
const SHORT_LIMITS_WAIT_MS = 50;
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
}, TEST_ROWS_TIMEOUT_MS);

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

async function enqueue(
  kind: string,
  scope: string,
  workspaceId = database.workspaceId,
): Promise<number> {
  return await queue.enqueue({ ...database.job(kind, scope), workspaceId });
}

/** How many jobs of each kind are running. */
async function runningByKind(): Promise<Record<string, number>> {
  const rows = await db.select({ kind: jobs.kind, status: jobs.status }).from(jobs);
  const running: Record<string, number> = {};
  for (const row of rows.filter((each) => each.status === 'running')) {
    running[row.kind] = (running[row.kind] ?? 0) + 1;
  }
  return running;
}

async function stateOf(run: Run): Promise<Run['state']> {
  return (await runRow(db, run.id)).state;
}

/**
 * A kind of three calls that goes on from where its checkpoint stands, and after each call but
 * the last hands itself back when the run is no longer running. Its first call waits at the gate.
 */
function threeCalls(first: ReturnType<typeof gate>): { kind: JobKind; calls: number[] } {
  const calls: number[] = [];
  const kind = kindOf(KIND, async (context) => {
    const where = context.claimed.job.checkpoint as { calls?: number } | null;
    for (let call = (where?.calls ?? 0) + 1; call <= 3; call += 1) {
      calls.push(call);
      if (call === 1) {
        await first.pass();
      }
      await context.checkpoint({ calls: call }, async () => {});
      if (call < 3 && context.shouldHandBack()) {
        return { kind: 'handBack' };
      }
    }
    return { kind: 'done', write: async () => {} };
  });
  return { kind, calls };
}

/** A run whose one job of three calls was paused during its first call and handed back. */
async function pausedInFirstCall(): Promise<{
  paused: ReturnType<typeof passBench>;
  id: number;
  run: Run;
  calls: number[];
}> {
  const first = held();
  const { kind, calls } = threeCalls(first);
  const paused = benchOf([kind]);
  const { setup, term, control, startRun } = paused;
  const id = await enqueue(KIND, 'scope-1');
  const run = await startRun(database.workspaceId);
  await pass(setup, term);
  await until(first.isEntered, 'the first call to start', PASS_WAIT_MS);
  await control.pause(database.workspaceId);
  await pass(setup, term);
  first.open();
  await until(() => term.inHand.size === 0, 'the job to hand itself back', PASS_WAIT_MS);
  return { paused, id, run, calls };
}

describe('the claims of a run', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test.each([
    { limits: {}, juniors: 2 },
    { limits: { junior: 1 }, juniors: 1 },
    { limits: { junior: 3 }, juniors: 3 },
  ])(
    'under the limits $limits the places of the junior role at once are $juniors, and of each other two',
    async ({ limits, juniors }) => {
      const waiting = held();
      const kinds = [
        countingKind('junior-work', waiting, { role: 'junior' }).kind,
        countingKind('middle-work', waiting, { role: 'middle' }).kind,
        countingKind('plain-work', waiting).kind,
      ];
      const { setup, term, startRun } = benchOf(kinds);
      setup.limits = async () => limits;
      for (const kind of kinds) {
        for (let scope = 0; scope < 6; scope += 1) {
          await enqueue(kind.name, `scope-${scope}`);
        }
      }
      await startRun(database.workspaceId);

      await pass(setup, term);

      expect(await runningByKind()).toEqual({
        'junior-work': juniors,
        'middle-work': 2,
        'plain-work': 2,
      });
    },
  );

  test('limits the provider changes after it answered do not change the pass', async () => {
    const { kind } = countingKind(KIND, held(), { role: 'junior' });
    const { setup, term, startRun } = benchOf([kind]);
    const limits: RoleLimits = { junior: 1 };
    setup.limits = async () => limits;
    const counting = setup.queue;
    setup.queue = {
      ...counting,
      claim: async (...args) => {
        const claimed = await counting.claim(...args);
        limits.junior = 3;
        return claimed;
      },
    };
    for (const scope of ['scope-1', 'scope-2', 'scope-3']) {
      await enqueue(KIND, scope);
    }
    await startRun(database.workspaceId);

    await pass(setup, term);

    expect(await runningByKind()).toEqual({ [KIND]: 1 });
  });

  test('with every place of every role taken nothing is claimed, and an unregistered job waits', async () => {
    const waiting = held();
    const kinds = [
      countingKind('junior-work', waiting, { role: 'junior' }).kind,
      countingKind('plain-work', waiting).kind,
    ];
    const { setup, term, claims, startRun } = benchOf(kinds);
    for (const kind of kinds) {
      for (const scope of ['scope-1', 'scope-2', 'scope-3']) {
        await enqueue(kind.name, scope);
      }
    }
    await startRun(database.workspaceId);
    await pass(setup, term);
    const unregistered = await enqueue('unregistered', 'scope-1');
    const claimsBefore = claims.length;

    await pass(setup, term);

    expect(claims).toHaveLength(claimsBefore);
    expect(await runningByKind()).toEqual({ 'junior-work': 2, 'plain-work': 2 });
    expect(await jobRow(db, unregistered)).toMatchObject({ status: 'queued' });
  });

  test("two workspaces' runs each take their own jobs and both end", async () => {
    const { kind, written } = countingKind(KIND);
    const { passUntil, startRun } = benchOf([kind]);
    const own = await startRun(database.workspaceId);
    const other = await startRun(database.otherWorkspaceId);
    const byRun = new Map<number, number[]>();
    for (const run of [own, other]) {
      const ids = [];
      for (const scope of ['scope-1', 'scope-2', 'scope-3']) {
        ids.push(await enqueue(KIND, scope, run.workspaceId));
      }
      byRun.set(run.id, ids);
    }

    await passUntil(
      async () => (await stateOf(own)) === 'ended' && (await stateOf(other)) === 'ended',
      'both runs to end',
    );

    for (const [runId, ids] of byRun) {
      for (const id of ids) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'done', runId });
        expect(written.get(id)).toBe(1);
      }
    }
  });

  test('limits that cannot be read are a fault for their workspace, and the others go on', async () => {
    const { kind } = countingKind(KIND, held());
    const { setup, term, faults, startRun } = benchOf([kind]);
    const error = new Error('the settings are not readable');
    let isFailing = true;
    setup.limits = async (workspaceId) => {
      if (isFailing && workspaceId === database.workspaceId) {
        throw error;
      }
      return {};
    };
    const own = await enqueue(KIND, 'scope-1');
    const other = await enqueue(KIND, 'scope-1', database.otherWorkspaceId);
    await startRun(database.workspaceId);
    await startRun(database.otherWorkspaceId);

    await pass(setup, term);

    expect(faults).toEqual([
      expect.objectContaining({
        where: 'pass',
        cause: error,
        message: expect.stringContaining(database.workspaceId),
      }),
    ]);
    expect(await jobRow(db, own)).toMatchObject({ status: 'queued' });
    expect(await jobRow(db, other)).toMatchObject({ status: 'running' });
    isFailing = false;
    await pass(setup, term);
    expect(await jobRow(db, own)).toMatchObject({ status: 'running' });
  });

  test('limits that do not come in time are a fault that names the workspace and the wait', async () => {
    const { kind } = countingKind(KIND, held());
    const { setup, term, faults, startRun } = benchOf([kind], {
      limitsWaitMs: SHORT_LIMITS_WAIT_MS,
    });
    setup.limits = (workspaceId) =>
      workspaceId === database.workspaceId ? new Promise(() => {}) : Promise.resolve({});
    const own = await enqueue(KIND, 'scope-1');
    const other = await enqueue(KIND, 'scope-1', database.otherWorkspaceId);
    await startRun(database.workspaceId);
    await startRun(database.otherWorkspaceId);

    await pass(setup, term);

    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ where: 'pass' });
    expect(faults[0]?.message).toContain(database.workspaceId);
    expect(faults[0]?.message).toContain(`${SHORT_LIMITS_WAIT_MS} ms`);
    expect(await jobRow(db, own)).toMatchObject({ status: 'queued' });
    expect(await jobRow(db, other)).toMatchObject({ status: 'running' });
  });

  test.each(['limits', 'claim'] as const)(
    'a lead lost during %s() claims nothing more and ends no run',
    async (during) => {
      let works = 0;
      const kind = kindOf(KIND, async () => {
        works += 1;
        return { kind: 'done', write: async () => {} };
      });
      const { setup, term, control, claims, lead, startRun } = benchOf([kind]);
      const first = await enqueue(KIND, 'scope-1');
      await enqueue(KIND, 'scope-2');
      const running = await startRun(database.workspaceId);
      const stopping = await startRun(database.otherWorkspaceId);
      await control.stop(database.otherWorkspaceId);
      const counting = setup.queue;
      if (during === 'limits') {
        setup.limits = async () => {
          lead.isLeading = false;
          return {};
        };
      } else {
        setup.queue = {
          ...counting,
          claim: async (...args) => {
            const claimed = await counting.claim(...args);
            lead.isLeading = false;
            return claimed;
          },
        };
      }

      await pass(setup, term);
      await Promise.all(term.inHand.values());

      expect(claims).toEqual(during === 'limits' ? [] : [first]);
      expect(works).toBe(0);
      expect(await jobRow(db, first)).toMatchObject({ status: 'queued', attempts: 0 });
      expect(await stateOf(running)).toBe('running');
      expect(await stateOf(stopping)).toBe('stopping');
      expect(term.abort.signal.aborted).toBe(true);
    },
  );

  test('a pause takes hold within one call, and the next pass claims nothing', async () => {
    const { paused, id, calls } = await pausedInFirstCall();
    const { setup, term, claims } = paused;

    expect(calls).toEqual([1]);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      checkpoint: { calls: 1 },
    });
    expect((await attemptRows(db)).map((attempt) => attempt.status)).toEqual(['ok']);
    const claimsBefore = claims.length;
    await pass(setup, term);
    expect(claims).toHaveLength(claimsBefore);
  });

  test('a resume goes on from the checkpoint and asks nothing twice', async () => {
    const { paused, run, calls } = await pausedInFirstCall();
    const { control, passUntil } = paused;

    await control.resume(database.workspaceId);
    await passUntil(async () => (await stateOf(run)) === 'ended', 'the run to end');

    expect(calls).toEqual([1, 2, 3]);
  });

  test('a job whose given-up work still runs is not claimed until that work ends', async () => {
    const slowGate = held();
    const slow = countingKind('slow', slowGate);
    const quick = countingKind('quick');
    const { setup, term, control, claims, passUntil, startRun } = benchOf([slow.kind, quick.kind], {
      abortLimitMs: SHORT_ABORT_LIMIT_MS,
    });
    const given = await enqueue('slow', 'scope-1');
    const first = await startRun(database.workspaceId);
    await pass(setup, term);
    await until(slowGate.isEntered, 'the work to come to its gate', PASS_WAIT_MS);
    await control.stop(database.workspaceId);
    await passUntil(async () => (await stateOf(first)) === 'ended', 'the first run to end');
    const others = [await enqueue('quick', 'scope-1'), await enqueue('quick', 'scope-2')];
    const second = await startRun(database.workspaceId);

    await passUntil(async () => {
      const rows = await Promise.all(others.map((id) => jobRow(db, id)));
      return rows.every((row) => row.status === 'done');
    }, 'the other jobs to be done');
    await pass(setup, term);

    expect(claims.filter((id) => id === given)).toHaveLength(1);
    expect(await jobRow(db, given)).toMatchObject({ status: 'queued' });
    expect(await stateOf(second)).toBe('running');
    slowGate.open();
    await until(() => !setup.busy.has(given), 'the work given up to end', PASS_WAIT_MS);
    await passUntil(async () => (await stateOf(second)) === 'ended', 'the second run to end');
    expect(await jobRow(db, given)).toMatchObject({ status: 'done', runId: second.id });
    expect(slow.written.get(given)).toBe(1);
  });

  test('a job in hand whose lease ran out is not claimed again, and its first attempt completes it', async () => {
    const waiting = held();
    const { kind, written } = countingKind(KIND, waiting);
    const { setup, term, claims, moveClock, startRun } = benchOf([kind]);
    const id = await enqueue(KIND, 'scope-1');
    await startRun(database.workspaceId);
    await pass(setup, term);
    await until(waiting.isEntered, 'the work to come to its gate', PASS_WAIT_MS);

    moveClock(LEASE_MS + 1);
    await pass(setup, term);
    waiting.open();
    await until(() => term.inHand.size === 0, 'the job to end', PASS_WAIT_MS);

    expect(claims).toEqual([id, null, null]);
    expect(await jobRow(db, id)).toMatchObject({ status: 'done' });
    expect(written.get(id)).toBe(1);
    expect((await attemptRows(db)).map((attempt) => attempt.status)).toEqual(['ok']);
  });

  test('a job whose place cannot be taken is a fault, and the job is handed back, not left running', async () => {
    let works = 0;
    const kind = kindOf(KIND, async () => {
      works += 1;
      return { kind: 'done', write: async () => {} };
    });
    const { setup, term, faults, claims, startRun } = benchOf([kind]);
    const error = new Error('the job is already in hand');
    term.slots = {
      ...term.slots,
      take: () => {
        throw error;
      },
    };
    const id = await enqueue(KIND, 'scope-1');
    await enqueue(KIND, 'scope-2');
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(claims).toEqual([id]);
    expect(works).toBe(0);
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(setup.busy.size).toBe(0);
    expect(term.inHand.size).toBe(0);
    expect(faults).toEqual([
      expect.objectContaining({
        where: 'pass',
        cause: error,
        message: expect.stringContaining(`run ${run.id} of workspace ${database.workspaceId}`),
      }),
    ]);
  });
});
