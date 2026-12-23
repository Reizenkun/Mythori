import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { aloneTurn } from '../../../../tools/dispatcher/pass/alone-turn.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { RoleWait } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Job, JobFilter } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptRows,
  closeQueueDatabase,
  jobRow,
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
import { LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

// How many jobs of each kind the run has.
const JOBS_EACH = 3;
// How many more passes the loop makes before a test says that they claimed nothing.
const MORE_PASSES = 5;
// The worker deaths in a row from which a job must run alone.
const DEATHS = 2;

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
}, TEST_ROWS_TIMEOUT_MS);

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

describe('a job that must run alone while its role is on trial', {
  timeout: PASS_TEST_TIMEOUT_MS,
}, () => {
  /** Two kinds of the junior role's and the middle role's works, and what a pass of them claims. */
  async function started() {
    const made = await startedPasses([heldKind('of junior'), heldKind('of middle', 'middle')]);
    const enqueue = (kind: string, scope: string): Promise<number> =>
      made.queue.enqueue(database.job(kind, scope));
    return {
      ...made,
      enqueue,
      /** Adds a job whose worker died so often that it must run alone. */
      enqueueAlone: async (kind: string, scope: string): Promise<number> => {
        const id = await enqueue(kind, scope);
        await db.update(jobs).set({ workerDeaths: DEATHS }).where(eq(jobs.id, id));
        return id;
      },
      /** The jobs one pass claims while the roles' holds are these. */
      claimedWith: async (...waits: RoleWait[]): Promise<number[]> => {
        made.setup.waiting = async () => waits;
        await pass(made.setup, made.term);
        return made.claims.filter((id) => id !== null);
      },
    };
  }

  test('a listed one is passed over for another job of its role, and stays as it was', async () => {
    const { enqueue, enqueueAlone, claimedWith, faults } = await started();
    const listed = await enqueueAlone('of junior', 'listed');
    const another = await enqueue('of junior', 'another');
    const before = await rowsOf([listed]);
    expect(before).toMatchObject([{ status: 'queued', attempts: 0, workerDeaths: DEATHS }]);

    expect(await claimedWith(waitOf('junior', { failedJobIds: [listed] }))).toEqual([another]);
    expect(await rowsOf([listed])).toEqual(before);
    expect(faults).toEqual([]);
  });

  test('a listed one is claimed when only other roles have another job, which waits for it', async () => {
    const { enqueue, enqueueAlone, claimedWith, faults } = await started();
    const listed = await enqueueAlone('of junior', 'listed');
    const ofOtherRole = await enqueue('of middle', 'another');

    expect(await claimedWith(waitOf('junior', { failedJobIds: [listed] }))).toEqual([listed]);
    await expectUntouched([ofOtherRole]);
    expect(faults).toEqual([]);
  });

  test('a listed one is claimed when the other jobs of its role are listed too', async () => {
    const { enqueue, enqueueAlone, claimedWith, faults } = await started();
    const listed = await enqueueAlone('of junior', 'listed');
    const another = await enqueue('of junior', 'another');

    const failedJobIds = [listed, another];
    expect(await claimedWith(waitOf('junior', { failedJobIds }))).toEqual([listed]);
    expect(faults).toEqual([]);
  });

  test('a listed one is passed over for one that must run alone too and is not listed', async () => {
    const { enqueueAlone, claimedWith, faults } = await started();
    const listed = await enqueueAlone('of junior', 'listed');
    const another = await enqueueAlone('of junior', 'another');

    expect(await claimedWith(waitOf('junior', { failedJobIds: [listed] }))).toEqual([another]);
    expect(faults).toEqual([]);
  });

  test('a listed one is claimed when the given-up work of the only other job still runs', async () => {
    const { setup, enqueue, enqueueAlone, claimedWith, faults } = await started();
    const listed = await enqueueAlone('of junior', 'listed');
    const another = await enqueue('of junior', 'another');
    setup.busy.add(another);
    try {
      expect(await claimedWith(waitOf('junior', { failedJobIds: [listed] }))).toEqual([listed]);
    } finally {
      setup.busy.delete(another);
    }
    expect(faults).toEqual([]);
  });

  test('of two roles that each list the job of the other the first job is claimed', async () => {
    const { enqueueAlone, claimedWith, faults } = await started();
    const ofJunior = await enqueueAlone('of junior', 'alone');
    const ofMiddle = await enqueueAlone('of middle', 'alone');

    const claimed = await claimedWith(
      waitOf('junior', { failedJobIds: [ofMiddle] }),
      waitOf('middle', { failedJobIds: [ofJunior] }),
    );
    expect(claimed).toEqual([ofJunior]);
    expect(faults).toEqual([]);
  });
});

describe('the looks for a job that must run alone while roles are on trial', {
  timeout: PASS_TEST_TIMEOUT_MS,
}, () => {
  /** What a look asks beside its workspace. */
  type Asked = Omit<JobFilter, 'workspaceId'>;

  const JUNIOR = ['of junior'];
  const MIDDLE = ['of middle'];
  const alone = (kinds: string[], ...exceptIds: number[]): Asked => ({
    kinds,
    exceptIds,
    minWorkerDeaths: DEATHS,
  });
  const whole = alone([...JUNIOR, ...MIDDLE]);
  const otherOfJunior: Asked = { kinds: JUNIOR, exceptIds: [7] };
  const refusal = new Error('the look was refused');
  const junior = waitOf('junior', { failedJobIds: [7] });
  const middle = waitOf('middle', { failedJobIds: [8] });

  test.each<{
    case: string;
    waits?: RoleWait[];
    /** What the looks are answered, in order; one beyond them is refused. */
    answers: (boolean | Error)[];
    /** The looks of the first run. */
    looks: Asked[];
    /** The looks of a second run, whose workspace has no hold; none when it is not given. */
    ofSecond?: Asked[];
    /** What the claim asks, for the last run; null when none is made. */
    claim: Asked | null;
    mayFollow: boolean;
    /** The pass is over once so many looks are answered. */
    overAfter?: number;
  }>([
    {
      case: 'with no job that must run alone there is one look',
      answers: [false],
      looks: [whole],
      claim: null,
      mayFollow: true,
    },
    {
      case: 'with a listed one alone, and another job of its role, the ordinary claims may follow',
      answers: [true, true, false, false],
      looks: [whole, otherOfJunior, alone(MIDDLE), alone(JUNIOR, 7)],
      claim: null,
      mayFollow: true,
    },
    {
      case: 'with no other job of the role the claim asks what the first look asked',
      answers: [true, false],
      looks: [whole, otherOfJunior],
      claim: whole,
      mayFollow: false,
    },
    {
      case: 'the kinds of the roles with no other job come first',
      answers: [true, true, true],
      looks: [whole, otherOfJunior, alone(MIDDLE)],
      claim: alone(MIDDLE),
      mayFollow: false,
    },
    {
      case: 'a look for another job that fails is told and ends the looks',
      answers: [true, refusal],
      looks: [whole, otherOfJunior],
      claim: null,
      mayFollow: false,
    },
    {
      case: 'a later look that fails is told and ends the looks',
      answers: [true, true, refusal],
      looks: [whole, otherOfJunior, alone(MIDDLE)],
      claim: null,
      mayFollow: false,
    },
    {
      case: 'a pass that is over once the first look is answered makes no other',
      answers: [true],
      looks: [whole],
      claim: null,
      mayFollow: false,
      overAfter: 1,
    },
    {
      case: 'a pass that is over once another job is found makes no later look',
      answers: [true, true],
      looks: [whole, otherOfJunior],
      claim: null,
      mayFollow: false,
      overAfter: 2,
    },
    {
      case: 'a run whose listed ones all step aside does not end the looks of the next',
      waits: [junior, middle],
      answers: [true, true, true, false, false, true],
      looks: [
        whole,
        otherOfJunior,
        { kinds: MIDDLE, exceptIds: [8] },
        alone(JUNIOR, 7),
        alone(MIDDLE, 8),
      ],
      ofSecond: [whole],
      claim: whole,
      mayFollow: false,
    },
  ])(
    '$case',
    async ({
      waits = [junior],
      answers,
      looks,
      ofSecond,
      claim,
      mayFollow,
      overAfter = Infinity,
    }) => {
      const { setup, term, startRun, faults } = passBench(database, [
        heldKind('of junior'),
        heldKind('of middle', 'middle'),
      ]);
      const { queue, calls } = standInQueue({
        anyClaimable: async () => {
          const answer = answers[callsOf(calls, 'anyClaimable').length - 1];
          if (typeof answer !== 'boolean') {
            throw answer ?? new Error('the row gives no answer to this look');
          }
          return answer;
        },
        claim: async () => null,
      });
      setup.queue = queue;
      setup.waiting = async (workspaceId) => (workspaceId === database.workspaceId ? waits : []);
      const runs = [await startRun(database.workspaceId)];
      if (ofSecond !== undefined) {
        runs.push(await startRun(database.otherWorkspaceId));
      }
      const told: unknown[][] = [];

      const answer = await aloneTurn(setup, term, runs, {
        goesOn: () => callsOf(calls, 'anyClaimable').length < overAfter,
        onFailed: (...failure) => told.push(failure),
      });

      const inWorkspace = (asked: Asked, workspaceId: string): JobFilter => ({
        ...asked,
        workspaceId,
      });
      expect(callsOf(calls, 'anyClaimable').map((call) => call.args[0])).toStrictEqual([
        ...looks.map((asked) => inWorkspace(asked, database.workspaceId)),
        ...(ofSecond ?? []).map((asked) => inWorkspace(asked, database.otherWorkspaceId)),
      ]);
      const last = runs.at(-1);
      expect(callsOf(calls, 'claim').map(({ args }) => [args[1], args[3]])).toStrictEqual(
        claim === null ? [] : [[inWorkspace(claim, last?.workspaceId ?? ''), last?.id]],
      );
      expect(answer).toBe(mayFollow);
      expect(told).toEqual(
        answers.includes(refusal)
          ? [[runs[0], 'the look for a job that must run alone failed', refusal]]
          : [],
      );
      expect(faults).toEqual([]);
    },
  );
});
