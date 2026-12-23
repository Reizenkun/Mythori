import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Run, RunControl } from '../../../../../runs/index.ts';
import { toldOf } from '../../../../tools/dispatcher/pass/call-limit.ts';
import { newTerm, pass } from '../../../../tools/dispatcher/pass/pass.ts';
import { DEFAULT_TIMING } from '../../../../tools/dispatcher/timing.ts';
import { createRegistry } from '../../../../tools/registry.ts';
import type { Fault, PassSetup, Term } from '../../../../types/dispatcher.ts';
import {
  advance,
  endless,
  faultList,
  kindOf,
  recordingHub,
  runner,
  standInClaimed,
  standInQueue,
  unhandledDuring,
} from '../work-bench.ts';

// How long a call of the tests' passes may take before it is told, in fake time.
const CALL_LIMIT_MS = 1_000;

// Long past the limit: a second fault of one call would have come by then.
const LONG_AFTER_MS = 10_000;

// The one kind registered: the stand-in's job, of kind 'stand-in', is of none.
const KIND = 'check';

// How the fault of a call told late ends.
const WAITS = ': the pass waits for it';

/** A running run of the workspace, as the control reads it. */
function runningRun(id: number, workspaceId: string): Run {
  return {
    id,
    workspaceId,
    projectId: null,
    state: 'running',
    scope: null,
    startedBy: '00000000-0000-4000-8000-0000000000ff',
    startedAt: new Date(0),
    endedAt: null,
    report: null,
  };
}

// The first run's claim gives a job of a kind nobody registered, so its run cannot start and the
// job is handed back; the second run's claim finds none, and with nothing left the run is ended.
const FIRST = runningRun(7, '00000000-0000-4000-8000-00000000000a');
const SECOND = runningRun(8, '00000000-0000-4000-8000-00000000000b');

// Why a hand-back fails when the world makes it fail.
const HAND_BACK_ERROR = new Error('the hand-back was refused');

/** The calls of a pass to the database that the limit covers. */
type CallName = 'live' | 'anyClaimable' | 'claim' | 'handBack' | 'fail' | 'anyActive' | 'end';

/** A call the world was asked, with what it was given. */
interface Asked {
  name: CallName;
  args: readonly unknown[];
}

/** Answers a call of the name with the value, once its hold lets it. */
type Called = <T>(name: CallName, args: readonly unknown[], value: () => T) => Promise<T>;

/**
 * The calls asked, in order, kept when each is made, and how a call is answered: at once, but the
 * first call of each name held, which waits until the test settles its hold.
 */
function holding(held: readonly CallName[]): {
  asked: Asked[];
  called: Called;
  holdOf: (name: CallName) => PromiseWithResolvers<void>;
} {
  const asked: Asked[] = [];
  const holds = new Map(held.map((name) => [name, Promise.withResolvers<void>()] as const));
  const waiting = new Map(holds);
  const called: Called = async (name, args, value) => {
    asked.push({ name, args });
    const hold = waiting.get(name);
    // Only the first call of a name waits: the pass makes the next one after it has answered.
    waiting.delete(name);
    if (hold !== undefined) {
      await hold.promise;
    }
    return value();
  };
  const holdOf = (name: CallName): PromiseWithResolvers<void> => {
    const hold = holds.get(name);
    if (hold === undefined) {
      throw new Error(`the world holds no call ${name}`);
    }
    return hold;
  };
  return { asked, called, holdOf };
}

/** A run control whose read gives the two runs and whose end ends none. */
function standInControl(called: Called): RunControl {
  const unused = (): never => {
    throw new Error('a pass makes no such call');
  };
  return {
    start: unused,
    pause: unused,
    resume: unused,
    stop: unused,
    liveOf: unused,
    live: () => called('live', [], () => [{ ...FIRST }, { ...SECOND }]),
    end: (runId) => called('end', [runId], () => null),
  };
}

/**
 * A pass's setup and term over the two runs, with no database. Every call answers at once but the
 * first call of each name held, which waits until the test answers or refuses it. Every call is
 * kept in `asked`, in order, when it is made. With handBackFails a hand-back rejects.
 */
function worldOf(held: readonly CallName[] = [], handBackFails = false) {
  const { asked, called, holdOf } = holding(held);
  const { queue } = standInQueue({
    anyClaimable: (...args) => called('anyClaimable', args, () => false),
    claim: (...args) =>
      called('claim', args, () => (args[3] === FIRST.id ? standInClaimed() : null)),
    handBack: (...args) =>
      called('handBack', args, () => {
        if (handBackFails) {
          throw HAND_BACK_ERROR;
        }
        return true;
      }),
    fail: (...args) => called('fail', args, () => 'queued' as const),
    anyActive: (...args) => called('anyActive', args, () => false),
  });
  const { faults, onFault } = faultList();
  const registry = createRegistry([kindOf(KIND, endless)]);
  const setup: PassSetup = {
    queue,
    control: standInControl(called),
    registry,
    runner: runner(queue, recordingHub().hub, onFault),
    limits: async () => ({}),
    waiting: async () => [],
    limitsWaitMs: DEFAULT_TIMING.limitsWaitMs,
    callLimitMs: CALL_LIMIT_MS,
    worker: 'loop',
    busy: new Set(),
    isLeading: () => true,
    nudge: () => {},
  };
  return {
    setup,
    term: newTerm(registry),
    asked,
    faults,
    /** Whether a call of the name was made. */
    isAsked: (name: CallName): boolean => asked.some((call) => call.name === name),
    /** Lets the held call of the name answer as it would have at once. */
    answer: (name: CallName): void => holdOf(name).resolve(),
    /** Makes the held call of the name reject with the error. */
    refuse: (name: CallName, error: Error): void => holdOf(name).reject(error),
  };
}

/** The fault of a call that has not answered within the limit. */
function toldFault(what: string, jobId?: number): Fault {
  const message = `${what} has not answered for ${CALL_LIMIT_MS} ms${WAITS}`;
  return jobId === undefined ? { where: 'pass', message } : { where: 'pass', message, jobId };
}

/** The faults of the calls told late, in order. */
function toldOnly(faults: readonly Fault[]): Fault[] {
  return faults.filter((fault) => fault.message.endsWith(WAITS));
}

/** Starts a pass of the world; isOver tells whether it has returned. */
function passing(world: { setup: PassSetup; term: Term }): { isOver: () => boolean } {
  let isOver = false;
  void pass(world.setup, world.term).then(() => {
    isOver = true;
  });
  return { isOver: () => isOver };
}

/** A call that answers with the value after ms of fake time. */
function answerAt<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}

/** A call that rejects with the error after ms of fake time. */
function refusalAt(ms: number, error: Error): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(error), ms);
  });
}

/**
 * A call that, as a query builder does, begins its work at each call of its then, and counts them
 * in begun. Its then gives the work's promise, followed, which is pending when given, as a
 * builder's is, and throws what the work throws. Typed as a promise, as a builder is.
 */
function lazyCall<T>(work: () => Promise<T>): { call: Promise<T>; begun: () => number } {
  let begun = 0;
  const thenable = {
    // biome-ignore lint/suspicious/noThenProperty: toldOf is given a thenable that is no promise
    then: (onAnswer?: (value: T) => unknown, onError?: (reason: unknown) => unknown) => {
      begun += 1;
      return work().then(onAnswer, onError);
    },
  };
  return { call: thenable as unknown as Promise<T>, begun: () => begun };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

const FIRST_RUN = `run ${FIRST.id} of workspace ${FIRST.workspaceId}`;
const SECOND_RUN = `run ${SECOND.id} of workspace ${SECOND.workspaceId}`;

test.each<{ name: CallName; what: string; jobId?: number; handBackFails?: boolean }>([
  { name: 'live', what: 'the read of the live runs' },
  { name: 'anyClaimable', what: `the look for a job that must run alone of ${FIRST_RUN}` },
  { name: 'claim', what: `a claim for ${FIRST_RUN}` },
  { name: 'handBack', what: 'the hand-back of job 1, claimed and not started', jobId: 1 },
  // Reached only when the hand-back fails, which is a fault of its own before the held call.
  {
    name: 'fail',
    what: 'the failure of job 1, claimed and not started',
    jobId: 1,
    handBackFails: true,
  },
  { name: 'anyActive', what: `the look for jobs left of ${SECOND_RUN}` },
  { name: 'end', what: `the end of ${SECOND_RUN}` },
])(
  '$name held past the limit: told once, at the limit, and the pass goes on when it answers',
  async ({ name, what, jobId, handBackFails = false }) => {
    const inTime = worldOf([], handBackFails);
    await pass(inTime.setup, inTime.term);
    const world = worldOf([name], handBackFails);

    const rejections = await unhandledDuring(async () => {
      const run = passing(world);
      await turn();
      expect(world.isAsked(name)).toBe(true);
      // The faults written before the held call began, as a failed hand-back's.
      const before = world.faults.length;
      await advance(CALL_LIMIT_MS - 1);
      expect(world.faults.slice(before)).toEqual([]);
      await advance(1);
      expect(world.faults.slice(before)).toStrictEqual([toldFault(what, jobId)]);
      expect(run.isOver()).toBe(false);
      await advance(LONG_AFTER_MS - CALL_LIMIT_MS);
      expect(world.faults.slice(before)).toHaveLength(1);
      world.answer(name);
      await turn();
      expect(run.isOver()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(world.asked).toEqual(inTime.asked);
      expect(world.faults.toSpliced(before, 1)).toEqual(inTime.faults);
    });

    expect(rejections).toEqual([]);
  },
);

test.each<{ case: string; atMs: number; told: Fault[] }>([
  { case: 'before the limit', atMs: CALL_LIMIT_MS - 1, told: [] },
  { case: 'after it was told', atMs: CALL_LIMIT_MS, told: [toldFault(`a claim for ${FIRST_RUN}`)] },
])(
  "a claim that rejects $case: its run's turn failed, and the pass goes on to the next run",
  async ({ atMs, told }) => {
    const error = new Error('the claim was refused');
    const world = worldOf(['claim']);

    const rejections = await unhandledDuring(async () => {
      const run = passing(world);
      await turn();
      await advance(atMs);
      world.refuse('claim', error);
      await turn();
      expect(run.isOver()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await advance(LONG_AFTER_MS);
      expect(world.faults).toStrictEqual([
        ...told,
        {
          where: 'pass',
          message: `${FIRST_RUN}: its turn to claim failed: ${error.message}`,
          cause: error,
        },
      ]);
      expect(world.asked.map((call) => call.name)).toEqual([
        'live',
        'anyClaimable',
        'anyClaimable',
        'claim',
        'claim',
        'anyActive',
        'end',
      ]);
      const claimed = world.asked.filter((call) => call.name === 'claim');
      expect(claimed.map((call) => call.args[3])).toEqual([FIRST.id, SECOND.id]);
    });

    expect(rejections).toEqual([]);
  },
);

test('a term aborted while a call is out: the fault still comes at the limit and names the call', async () => {
  const world = worldOf(['live']);
  const run = passing(world);
  await turn();

  await advance(CALL_LIMIT_MS / 2);
  world.term.abort.abort(new Error('the loop stops'));
  await advance(CALL_LIMIT_MS / 2 - 1);
  expect(world.faults).toEqual([]);
  await advance(1);
  expect(world.faults).toStrictEqual([toldFault('the read of the live runs')]);
  world.answer('live');
  await turn();

  expect(run.isOver()).toBe(true);
  expect(world.asked.map((call) => call.name)).toEqual(['live']);
  expect(vi.getTimerCount()).toBe(0);
});

test('two calls of one pass, each late: one fault for each', async () => {
  const world = worldOf(['live', 'end']);
  const run = passing(world);
  await turn();

  await advance(CALL_LIMIT_MS);
  world.answer('live');
  await turn();
  expect(world.isAsked('end')).toBe(true);
  await advance(CALL_LIMIT_MS);
  world.answer('end');
  await turn();

  expect(run.isOver()).toBe(true);
  expect(toldOnly(world.faults)).toStrictEqual([
    toldFault('the read of the live runs'),
    toldFault(`the end of ${SECOND_RUN}`),
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

describe('a told call', () => {
  test('that answers before the limit: its answer, no fault, and no timer left', async () => {
    const { setup, faults } = worldOf();

    const told = toldOf(setup, {
      what: 'a call',
      ask: () => answerAt(CALL_LIMIT_MS - 1, 'its answer'),
    });
    await advance(CALL_LIMIT_MS - 1);

    await expect(told).resolves.toBe('its answer');
    expect(vi.getTimerCount()).toBe(0);
    await advance(LONG_AFTER_MS);
    expect(faults).toEqual([]);
  });

  test.each<{ case: string; ask: (error: Error) => () => Promise<never> }>([
    { case: 'rejects before the limit', ask: (error) => () => refusalAt(CALL_LIMIT_MS - 1, error) },
    {
      case: 'throws at the call',
      ask: (error) => () => {
        throw error;
      },
    },
  ])('that $case: its error thrown on, no fault, and no timer left', async ({ ask }) => {
    const error = new Error('the call failed');
    const { setup, faults } = worldOf();

    const rejections = await unhandledDuring(async () => {
      const told = toldOf(setup, { what: 'a call', ask: ask(error) });
      const outcome = told.then(
        () => 'answered',
        (thrown: unknown) => thrown,
      );
      await advance(CALL_LIMIT_MS - 1);
      expect(await outcome).toBe(error);
      expect(vi.getTimerCount()).toBe(0);
      await advance(LONG_AFTER_MS);
      expect(faults).toEqual([]);
    });

    expect(rejections).toEqual([]);
  });

  test('a limit and a call changed while it is out move neither its fault nor its words', async () => {
    const { setup, faults } = worldOf();
    const answered = Promise.withResolvers<string>();
    const call = { what: 'a call', ask: () => answered.promise, jobId: 1 };

    const told = toldOf(setup, call);
    setup.callLimitMs = 5 * CALL_LIMIT_MS;
    call.what = 'another call';
    call.jobId = 2;
    await advance(CALL_LIMIT_MS - 1);
    expect(faults).toEqual([]);
    await advance(1);

    expect(faults).toStrictEqual([toldFault('a call', 1)]);
    answered.resolve('its answer');
    await expect(told).resolves.toBe('its answer');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('that gives a thenable which begins its work at each then: begun once, and its answer given', async () => {
    const { setup, faults } = worldOf();
    const lazy = lazyCall(() => Promise.resolve('its answer'));

    const told = toldOf(setup, { what: 'a call', ask: () => lazy.call });

    await expect(told).resolves.toBe('its answer');
    // Its then is called in a microtask, not at the call: read once they have all run.
    await turn();
    expect(lazy.begun()).toBe(1);
    expect(faults).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('that gives such a thenable which never answers: one fault at the limit, and begun once', async () => {
    const { setup, faults } = worldOf();
    const lazy = lazyCall(() => new Promise<string>(() => {}));

    void toldOf(setup, { what: 'a call', ask: () => lazy.call });
    // Past the fault's moment and the microtasks after it, where a second then would come.
    await advance(CALL_LIMIT_MS);
    await turn();

    expect(faults).toStrictEqual([toldFault('a call')]);
    expect(lazy.begun()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('that gives a plain value, typed past the compiler: its answer, no fault, and no timer left', async () => {
    const { setup, faults } = worldOf();
    const plain = 'its answer' as unknown as Promise<string>;

    const told = toldOf(setup, { what: 'a call', ask: () => plain });

    await expect(told).resolves.toBe('its answer');
    expect(vi.getTimerCount()).toBe(0);
    await advance(LONG_AFTER_MS);
    expect(faults).toEqual([]);
  });

  test('that gives a thenable whose then throws: what it threw thrown on, and no timer left', async () => {
    const error = new Error('its then failed');
    const { setup, faults } = worldOf();
    const lazy = lazyCall<string>(() => {
      throw error;
    });

    const rejections = await unhandledDuring(async () => {
      const told = toldOf(setup, { what: 'a call', ask: () => lazy.call });
      const outcome = told.then(
        () => 'answered',
        (thrown: unknown) => thrown,
      );
      expect(await outcome).toBe(error);
      expect(lazy.begun()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      await advance(LONG_AFTER_MS);
      expect(faults).toEqual([]);
    });

    expect(rejections).toEqual([]);
  });
});
