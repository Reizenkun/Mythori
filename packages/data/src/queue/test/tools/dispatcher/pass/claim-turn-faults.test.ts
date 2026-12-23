import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { HubEvent } from '../../../../../events/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { newTerm, pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { Fault, PassSetup, RoleLimits } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Claimed, JobFilter, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  jobRow,
  openQueueDatabase,
  returnedByLead,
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

async function enqueue(scope: string, workspaceId = database.workspaceId): Promise<number> {
  return await queue.enqueue({ ...database.job(KIND, scope), workspaceId });
}

/**
 * Passes once over two running runs with a job each, while the limits of the test's own workspace
 * come from the function given and the other workspace's are empty. Expects one fault of the pass,
 * naming the own run and its workspace, nothing claimed for that workspace, and the other run's
 * job done; gives that fault.
 */
async function passWithOwnLimits(ownLimits: () => Promise<RoleLimits>): Promise<Fault> {
  const { kind, written } = countingKind(KIND);
  const { setup, term, faults, claims, startRun } = benchOf([kind]);
  setup.limits = (workspaceId) =>
    workspaceId === database.workspaceId ? ownLimits() : Promise.resolve({});
  const own = await enqueue('scope-1');
  const other = await enqueue('scope-1', database.otherWorkspaceId);
  const run = await startRun(database.workspaceId);
  await startRun(database.otherWorkspaceId);

  await pass(setup, term);

  await until(() => written.has(other), "the other workspace's job to be done", PASS_WAIT_MS);
  expect(faults).toEqual([
    expect.objectContaining({
      where: 'pass',
      message: expect.stringContaining(`run ${run.id} of workspace ${database.workspaceId}`),
    }),
  ]);
  expect(claims).not.toContain(own);
  expect(await jobRow(db, own)).toMatchObject({ status: 'queued', runId: null });
  return faults[0] as Fault;
}

/**
 * Makes the hand-back of the setup's queue reject with the error, and its failure answer from a
 * stand-in queue: as an attempt that owns its job, or rejecting with failError when one is given.
 * Gives the stand-in's calls.
 */
function handBackRejects(
  setup: PassSetup,
  handBackError: Error,
  failError?: Error,
): ReturnType<typeof standInQueue>['calls'] {
  const failing: Partial<Queue> =
    failError === undefined ? {} : { fail: () => Promise.reject(failError) };
  const { queue: standIn, calls } = standInQueue({
    handBack: () => Promise.reject(handBackError),
    ...failing,
  });
  setup.queue = { ...setup.queue, handBack: standIn.handBack, fail: standIn.fail };
  return calls;
}

/** Makes the bench's claims lose the lead once answered: the pass is over when a job is given. */
function claimAsLeadIsLost(made: ReturnType<typeof passBench>): void {
  const { setup, lead } = made;
  const claim = setup.queue.claim;
  setup.queue = {
    ...setup.queue,
    claim: async (...args) => {
      const claimed = await claim(...args);
      lead.isLeading = false;
      return claimed;
    },
  };
}

/**
 * The failure a turn asks for a claimed job it could not hand back: always tried again, with its
 * count of worker deaths kept, as the hand-back would keep it.
 */
function failOf(id: number): { operation: string; args: unknown[] } {
  const claimed = expect.objectContaining({ job: expect.objectContaining({ id }) });
  return {
    operation: 'fail',
    args: [claimed, 'internal', { retry: true, keepsWorkerDeaths: true }],
  };
}

/**
 * Keeps, in order, what the setup does with a job it does not start: each answer of the hand-back,
 * each event its hub sends of a job, and each fault. Call it after the setup's queue is scripted.
 */
function stepsOf(setup: PassSetup): string[] {
  const steps: string[] = [];
  const { handBack } = setup.queue;
  const { hub, onFault } = setup.runner;
  setup.queue = {
    ...setup.queue,
    handBack: async (...args) => {
      const isHandedBack = await handBack(...args);
      steps.push('handed back');
      return isHandedBack;
    },
  };
  hub.subscribe((event) => {
    if (event.type.startsWith('job.')) {
      steps.push(event.type);
    }
  });
  const sink: typeof onFault = (fault) => {
    steps.push(`fault: ${fault.message}`);
    onFault(fault);
  };
  setup.runner = { ...setup.runner, onFault: sink };
  return steps;
}

/** The fleeting event of a job of the test's own workspace that left work, as the hub sends it. */
function leftEvent(id: number, kind: string, scope: string): HubEvent {
  const { workspaceId } = database;
  const createdAt: number = expect.any(Number);
  return {
    id: null,
    workspaceId,
    channel: 'work',
    type: 'job.ended',
    payload: { id, kind, scope },
    createdAt,
  };
}

/** The fault of a claimed job that was not started and could not be handed back. */
function handBackFault(id: number, cause: Error): Fault {
  const message = `job ${id} was not started and could not be handed back: ${cause.message}`;
  return { where: 'pass', message, cause, jobId: id };
}

describe('limits that are not an object', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test.each<{ given: string; answer: unknown; word: string }>([
    { given: 'null', answer: null, word: 'null' },
    { given: 'undefined', answer: undefined, word: 'undefined' },
    { given: 'a string', answer: 'abc', word: 'string' },
    { given: 'a number', answer: 3, word: 'number' },
    { given: 'a symbol', answer: Symbol('limits'), word: 'symbol' },
    { given: 'an array', answer: [3, 3], word: 'an array' },
    { given: 'a function', answer: () => ({ junior: 3 }), word: 'function' },
  ])(
    'limits given as $given are a fault of their workspace, named by the kind of the value',
    async ({ answer, word }) => {
      const fault = await passWithOwnLimits(async () => answer as RoleLimits);

      expect(fault.message).toMatch(new RegExp(`are not an object: ${word}$`));
    },
  );

  test("limits whose getter throws are a fault of their workspace, with the getter's error", async () => {
    const error = new Error('the setting could not be read');
    const limits = Object.defineProperty({}, 'not a role', {
      enumerable: true,
      get: () => {
        throw error;
      },
    });

    const fault = await passWithOwnLimits(async () => limits);

    expect(fault.cause).toBe(error);
  });

  test('limits whose keys cannot be read are a fault of their workspace, with the error', async () => {
    const error = new Error('the keys of the settings could not be read');
    const limits = new Proxy(
      {},
      {
        ownKeys: () => {
          throw error;
        },
      },
    );

    const fault = await passWithOwnLimits(async () => limits);

    expect(fault.cause).toBe(error);
  });

  test('a provider that throws instead of giving a promise is a fault of its workspace', async () => {
    const error = new Error('the settings are not there');

    const fault = await passWithOwnLimits(() => {
      throw error;
    });

    expect(fault.cause).toBe(error);
  });
});

describe('a claim turn that fails', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('a job whose place cannot be taken and that cannot be handed back is failed to be tried again, and the turn throws the place error', async () => {
    const { kind } = countingKind(KIND);
    const { setup, term, faults, startRun } = benchOf([kind]);
    const placeError = new Error('the job is already in hand');
    const handBackError = new Error('the job could not be handed back');
    term.slots = {
      ...term.slots,
      take: () => {
        throw placeError;
      },
    };
    const calls = handBackRejects(setup, handBackError);
    const id = await enqueue('scope-1');
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(callsOf(calls, 'fail')).toEqual([failOf(id)]);
    // The hand-back's fault comes first: the turn writes it before it throws the place's error.
    expect(faults).toEqual([
      handBackFault(id, handBackError),
      {
        where: 'pass',
        message: expect.stringContaining(`run ${run.id} of workspace ${database.workspaceId}`),
        cause: placeError,
      },
    ]);
    expect(setup.busy.size).toBe(0);
    expect(term.inHand.size).toBe(0);
  });

  test('a claimed job of a kind not registered is handed back, told to have left work, and then a fault that names the kind', async () => {
    const { kind } = countingKind(KIND);
    const { setup, term, faults, heard, startRun } = benchOf([kind]);
    // An empty list of kinds narrows nothing, so the claim takes a job of a kind the registry does
    // not know. The turn claims no more after it hands that job back, so every call may pass it.
    const claim = setup.queue.claim;
    setup.queue = {
      ...setup.queue,
      claim: (worker, filter, leaseMs, runId) =>
        claim(worker, { ...filter, kinds: [] }, leaseMs, runId),
    };
    const steps = stepsOf(setup);
    const id = await queue.enqueue(database.job('unregistered', 'scope-1'));
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(faults).toEqual([
      expect.objectContaining({
        where: 'pass',
        message: expect.stringContaining(
          `run ${run.id} of workspace ${database.workspaceId}: its turn to claim failed: ` +
            `job ${id} was claimed for kind unregistered, which is not registered`,
        ),
      }),
    ]);
    expect(steps).toEqual(['handed back', 'job.ended', `fault: ${faults[0]?.message}`]);
    expect(heard.filter((event) => event.type === 'job.ended')).toEqual([
      leftEvent(id, 'unregistered', 'scope-1'),
    ]);
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(setup.busy.size).toBe(0);
    expect(term.inHand.size).toBe(0);
  });

  test('a claim that fails is a fault, the job claimed before it is done, and the next pass claims the rest', async () => {
    const { kind, written } = countingKind(KIND);
    const { setup, term, faults, startRun } = benchOf([kind]);
    const error = new Error('the queue could not be read');
    const claim = setup.queue.claim;
    let calls = 0;
    setup.queue = {
      ...setup.queue,
      claim: (...args) => {
        calls += 1;
        return calls === 2 ? Promise.reject(error) : claim(...args);
      },
    };
    const first = await enqueue('scope-1');
    const second = await enqueue('scope-2');
    const run = await startRun(database.workspaceId);

    await pass(setup, term);
    await until(() => term.inHand.size === 0, 'the first job to end', PASS_WAIT_MS);

    expect(faults).toEqual([
      {
        where: 'pass',
        message: expect.stringContaining(`run ${run.id} of workspace ${database.workspaceId}`),
        cause: error,
      },
    ]);
    expect(await jobRow(db, first)).toMatchObject({ status: 'done' });
    expect(await jobRow(db, second)).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await runRow(db, run.id)).state).toBe('running');

    await pass(setup, term);
    await until(() => term.inHand.size === 0, 'the second job to end', PASS_WAIT_MS);

    expect(await jobRow(db, second)).toMatchObject({ status: 'done' });
    expect([...written]).toEqual([
      [first, 1],
      [second, 1],
    ]);
    expect(faults).toHaveLength(1);
  });
});

describe('a claim that answers when its pass is over', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('its job is handed back without a run, and stays busy under the later term that claimed it', async () => {
    const answered = gate();
    const working = gate();
    try {
      const { kind, written } = countingKind(KIND, working);
      const { setup, term: earlier, faults, startRun } = benchOf([kind]);
      const later = newTerm(setup.registry);
      // The first claim waits at a gate once the queue has answered it; every job given is kept.
      const claim = setup.queue.claim;
      const given: Claimed[] = [];
      let calls = 0;
      setup.queue = {
        ...setup.queue,
        claim: async (...args) => {
          calls += 1;
          const call = calls;
          const claimed = await claim(...args);
          if (claimed !== null) {
            given.push(claimed);
          }
          if (call === 1) {
            await answered.pass();
          }
          return claimed;
        },
      };
      const id = await enqueue('scope-1');
      await startRun(database.workspaceId);

      const earlierPass = pass(setup, earlier);
      await until(() => answered.isEntered(), 'the first claim to be answered', PASS_WAIT_MS);
      earlier.abort.abort(new Error('the lead was lost'));
      expect(await returnedByLead(queue)).toBe(1);
      await pass(setup, later);
      await until(() => working.isEntered(), "the later term's work to begin", PASS_WAIT_MS);
      answered.open();
      await earlierPass;
      // A run the earlier term had started would end now: its signal is aborted.
      await Promise.all(earlier.inHand.values());

      expect(faults).toEqual([]);
      expect(given.map((claimed) => claimed.job.id)).toEqual([id, id]);
      expect(setup.busy.has(id)).toBe(true);
      expect(await jobRow(db, id)).toMatchObject({
        status: 'running',
        attemptId: given[1]?.attemptId,
      });

      working.open();
      await Promise.all(later.inHand.values());

      expect(await jobRow(db, id)).toMatchObject({ status: 'done' });
      expect([...written]).toEqual([[id, 1]]);
      expect(faults).toEqual([]);
    } finally {
      answered.open();
      working.open();
    }
  });
});

describe('a claimed job that is not started', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('is told to have left work once its hand-back has answered, as the claim gave it', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const { setup, term, faults, heard, startRun } = made;
    claimAsLeadIsLost(made);
    const answered = gate();
    const { queue: standIn, calls } = standInQueue({
      handBack: async (claimed) => {
        // The queue holds the claimed job itself: what it does to it meanwhile is not told.
        claimed.job.scope = 'changed';
        claimed.job.workspaceId = database.otherWorkspaceId;
        await answered.pass();
        return true;
      },
    });
    setup.queue = { ...setup.queue, handBack: standIn.handBack };
    const id = await enqueue('scope-1');
    await startRun(database.workspaceId);
    const jobEvents = (): HubEvent[] => heard.filter((event) => event.type.startsWith('job.'));

    const passing = pass(setup, term);
    try {
      await until(() => answered.isEntered(), 'the job to be handed back', PASS_WAIT_MS);
      expect(jobEvents()).toEqual([]);
    } finally {
      answered.open();
    }
    await passing;

    expect(callsOf(calls, 'handBack')).toHaveLength(1);
    expect(jobEvents()).toEqual([leftEvent(id, KIND, 'scope-1')]);
    expect(faults).toEqual([]);
  });
});

describe('a claimed job that is not started and cannot be handed back', {
  timeout: PASS_TEST_TIMEOUT_MS,
}, () => {
  test('when its claim answers after the pass is over, it is failed to be tried again, takes no place, is not busy, and is told to have left work', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const { setup, term, faults, startRun } = made;
    const handBackError = new Error('the job could not be handed back');
    claimAsLeadIsLost(made);
    const calls = handBackRejects(setup, handBackError);
    const steps = stepsOf(setup);
    const id = await enqueue('scope-1');
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(callsOf(calls, 'fail')).toEqual([failOf(id)]);
    expect(faults).toEqual([handBackFault(id, handBackError)]);
    expect(steps).toEqual([`fault: ${faults[0]?.message}`, 'job.ended']);
    expect(term.slots.countOf(run.id)).toBe(0);
    expect(setup.busy.size).toBe(0);
    expect(term.inHand.size).toBe(0);
  });

  test('when its failure cannot be recorded either, that is a second fault, it is told to have left work after both, and the turn does not throw', async () => {
    const made = benchOf([countingKind(KIND).kind]);
    const { setup, term, faults, startRun } = made;
    const handBackError = new Error('the job could not be handed back');
    const failError = new Error('the failure could not be recorded');
    claimAsLeadIsLost(made);
    handBackRejects(setup, handBackError, failError);
    const steps = stepsOf(setup);
    const id = await enqueue('scope-1');
    await startRun(database.workspaceId);

    await pass(setup, term);

    // No fault of the run's turn: the turn returned.
    expect(faults).toEqual([
      handBackFault(id, handBackError),
      {
        where: 'pass',
        message: `job ${id}: its failure could not be recorded either: ${failError.message}`,
        cause: failError,
        jobId: id,
      },
    ]);
    expect(steps).toEqual([...faults.map((fault) => `fault: ${fault.message}`), 'job.ended']);
  });

  test('a failure asked by an attempt that handed its job back is lost, and the job stays with the attempt that claimed it next', async () => {
    const id = await enqueue('scope-1');
    const first = await claimOne(queue);
    expect(await queue.handBack(first)).toBe(true);
    const second = await claimOne(queue);

    expect(await queue.fail(first, 'internal', { retry: true })).toBe('lost');

    expect(await jobRow(db, id)).toMatchObject({
      status: 'running',
      attemptId: second.attemptId,
    });
    expect(await attemptOf(db, first.attemptId)).toMatchObject({ status: 'ok' });
  });
});

describe('a claim turn while a model role waits', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test("every claim of the turn leaves out the waiting role's kinds, and their jobs stay queued", async () => {
    const waits = countingKind('waits', undefined, { role: 'junior' });
    const free = countingKind('free', undefined, { role: 'middle' });
    const plain = countingKind(KIND);
    const { setup, term, claims, faults, startRun } = benchOf([waits.kind, free.kind, plain.kind]);
    setup.waiting = async () => [waitOf('junior')];
    const { claim } = setup.queue;
    const filters: JobFilter[] = [];
    setup.queue = {
      ...setup.queue,
      claim: (worker, filter, leaseMs, runId) => {
        filters.push(filter);
        return claim(worker, filter, leaseMs, runId);
      },
    };
    const waiting = await queue.enqueue(database.job('waits', 'scope-1'));
    const served = await queue.enqueue(database.job('free', 'scope-1'));
    await startRun(database.workspaceId);

    await pass(setup, term);

    // The second claim's list is made anew, after the first gave a job.
    expect(claims).toEqual([served, null]);
    expect(filters.map((filter) => filter.kinds)).toEqual([
      ['free', KIND],
      ['free', KIND],
    ]);
    expect(await jobRow(db, waiting)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(faults).toEqual([]);
  });

  test("with every kind's role waiting the turn makes no claim, and the run goes on", async () => {
    const waits = countingKind('waits', undefined, { role: 'junior' });
    const waitsToo = countingKind('waits too', undefined, { role: 'middle' });
    const { setup, term, faults, startRun } = benchOf([waits.kind, waitsToo.kind]);
    setup.waiting = async () => [waitOf('junior'), waitOf('middle')];
    const { queue: standIn, calls } = standInQueue({
      claim: async () => null,
      anyActive: async () => true,
    });
    setup.queue = standIn;
    const run = await startRun(database.workspaceId);

    await pass(setup, term);

    expect(callsOf(calls, 'claim')).toEqual([]);
    expect(faults).toEqual([]);
    expect((await runRow(db, run.id)).state).toBe('running');
  });
});
