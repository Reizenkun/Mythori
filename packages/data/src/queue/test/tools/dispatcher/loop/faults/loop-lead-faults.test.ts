import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { reasonOf } from '../../../../../../errors/index.ts';
import type { Run, RunControl } from '../../../../../../runs/index.ts';
import { startLoop } from '../../../../../tools/dispatcher/loop.ts';
import { createRegistry } from '../../../../../tools/registry.ts';
import type { DispatcherTiming, FaultSink } from '../../../../../types/dispatcher.ts';
import type { ReturnedJob } from '../../../../../types/lead.ts';
import {
  advance,
  callsOf,
  endless,
  faultList,
  kindOf,
  recordingHub,
  standInQueue,
} from '../../work-bench.ts';
import {
  leading,
  RUN,
  STAND_IN_TIMING,
  standInLock,
  standInLoop,
  stopOf,
} from './loop-stand-ins.ts';

const { leadRetryMs, lookAgainMs } = STAND_IN_TIMING;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Moves time to one millisecond short of ms, reads that the count has not moved, then moves the
 * last millisecond and reads that it grew by one.
 */
async function comesAfter(count: () => number, ms: number): Promise<void> {
  const before = count();
  await advance(ms - 1);
  expect(count()).toBe(before);
  await advance(1);
  expect(count()).toBe(before + 1);
}

describe('the tries at the lead', () => {
  test('a try that rejects is told, and the next comes after the retry rest and leads', async () => {
    const failure = new Error('the server is gone');
    const made = standInLoop({ tries: [() => Promise.reject(failure), standInLock()] });
    await advance(0);
    expect(made.takes()).toBe(1);
    expect(made.faults).toEqual([
      {
        where: 'lead',
        message: 'the lead of the queue could not be taken: the server is gone',
        cause: failure,
      },
    ]);

    await comesAfter(made.takes, leadRetryMs);
    expect(made.lives()).toBe(1);
  });

  test.each<{ case: string; value: unknown }>([
    { case: 'a string', value: 'x' },
    { case: 'an empty string', value: '' },
    { case: 'undefined', value: undefined },
    { case: 'an error with no message', value: new Error('') },
    { case: 'an object whose message is a number', value: { message: 42 } },
  ])('a try that rejects with $case is told with its reason', async ({ value }) => {
    const made = standInLoop({ tries: [() => Promise.reject(value)] });
    await advance(0);
    expect(made.takes()).toBe(1);
    expect(made.faults.map((fault) => fault.message)).toEqual([
      `the lead of the queue could not be taken: ${reasonOf(value)}`,
    ]);
  });

  test('a try that finds the lead taken is not hurried by a nudge', async () => {
    const made = standInLoop({ tries: [null] });
    await advance(0);
    expect(made.takes()).toBe(1);

    made.loop.nudge();
    await advance(0);
    expect(made.takes()).toBe(1);
    await comesAfter(made.takes, leadRetryMs);
  });

  test('a lock no longer held when given is given up at once, with no return and no pass', async () => {
    const held = standInLock({ isHeld: () => false });
    const made = standInLoop({ tries: [held] });
    await advance(0);
    expect(held.releases()).toBe(1);

    expect(held.returns).toEqual([]);
    expect(made.lives()).toBe(0);
    await comesAfter(made.takes, leadRetryMs);
  });

  test('a sink that throws does not stop the tries: the next comes and leads', async () => {
    const failure = new Error('the server is gone');
    const onFault = vi.fn<FaultSink>(() => {
      throw new Error('the journal is full');
    });
    const made = standInLoop({ tries: [() => Promise.reject(failure), standInLock()], onFault });
    await advance(0);
    expect(made.takes()).toBe(1);
    expect(onFault).toHaveBeenCalledTimes(1);
    expect(onFault).toHaveBeenCalledWith({
      where: 'lead',
      message: 'the lead of the queue could not be taken: the server is gone',
      cause: failure,
    });
    expect(onFault.mock.results[0]?.type).toBe('throw');

    await comesAfter(made.takes, leadRetryMs);
    expect(made.lives()).toBe(1);
    expect(onFault).toHaveBeenCalledTimes(1);
  });

  test.each<{ case: string; timing: Partial<DispatcherTiming> }>([
    {
      case: 'a drain limit not longer than the abort limit',
      timing: { drainLimitMs: 100, abortLimitMs: 100 },
    },
    { case: 'a lease of 2 ms', timing: { leaseMs: 2 } },
  ])('a loop with $case is refused before it tries to take the lead', async ({ timing }) => {
    const { queue, calls } = standInQueue({ takeLead: async () => null });
    // The loop is refused before it begins: nothing calls the control.
    const refused = async (): Promise<never> => {
      throw new Error('a refused loop calls nothing');
    };
    const control: RunControl = {
      start: refused,
      pause: refused,
      resume: refused,
      stop: refused,
      end: refused,
      live: refused,
      liveOf: refused,
    };
    const setup = {
      queue,
      control,
      registry: createRegistry([]),
      hub: recordingHub().hub,
      limits: async () => ({}),
      waiting: async () => [],
      worker: 'loop',
      onFault: faultList().onFault,
      timing,
    };

    expect(() => startLoop(setup)).toThrow(TypeError);
    await advance(0);
    expect(callsOf(calls, 'takeLead')).toEqual([]);
  });
});

describe('the return of the jobs left running', () => {
  test('a return that rejects is told, the lead is given up, no job is told to have left work, and the next try leads', async () => {
    const failure = new Error('the return ran out of time');
    const first = standInLock({ returnAbandoned: () => Promise.reject(failure) });
    const made = standInLoop({ tries: [first, standInLock()] });
    await advance(0);
    expect(first.releases()).toBe(1);
    expect(made.faults).toEqual([
      {
        where: 'lead',
        message:
          'the jobs left running could not be returned to the queue: the return ran out of time',
        cause: failure,
      },
    ]);

    await advance(leadRetryMs - 1);
    expect(made.takes()).toBe(1);
    expect(made.lives()).toBe(0);
    await advance(1);
    expect(made.takes()).toBe(2);
    expect(made.lives()).toBe(1);
    expect(made.heard).toEqual([]);
  });

  test('while the return is out no job is told to have left work; once it answers its jobs are, in its order, before the first claim', async () => {
    // Not in the order of their ids: the order told is the return's.
    const jobs: ReturnedJob[] = [
      { id: 5, workspaceId: 'workspace-b', kind: 'other', scope: 'scope-5' },
      { id: 3, workspaceId: RUN.workspaceId, kind: 'check', scope: 'scope-3' },
    ];
    const returning = Promise.withResolvers<ReturnedJob[]>();
    const held = standInLock({ returnAbandoned: () => returning.promise });
    // How many events had been sent at each claim.
    const heardAtClaims: number[] = [];
    const made = standInLoop({
      tries: [held],
      kinds: [kindOf('check', endless)],
      live: async () => [RUN],
      queue: {
        claim: async () => {
          heardAtClaims.push(made.heard.length);
          return null;
        },
        anyActive: async () => true,
      },
    });
    await advance(lookAgainMs);
    expect(held.returns).toEqual([[]]);
    expect(made.heard).toEqual([]);

    returning.resolve(jobs);
    await advance(0);

    expect(made.heard).toEqual(
      jobs.map(({ workspaceId, ...payload }) => ({
        id: null,
        workspaceId,
        channel: 'work',
        type: 'job.ended',
        payload,
        createdAt: expect.any(Number),
      })),
    );
    expect(heardAtClaims).toEqual([jobs.length]);
    expect(made.faults).toEqual([]);
  });

  test("a release that rejects after a failed return is told after the return's fault", async () => {
    const returnFailure = new Error('the return ran out of time');
    const releaseFailure = new Error('the connection broke');
    const held = standInLock({
      returnAbandoned: () => Promise.reject(returnFailure),
      release: () => Promise.reject(releaseFailure),
    });
    const made = standInLoop({ tries: [held] });
    await advance(0);
    expect(made.faults).toEqual([
      {
        where: 'lead',
        message:
          'the jobs left running could not be returned to the queue: the return ran out of time',
        cause: returnFailure,
      },
      {
        where: 'lead',
        message: "the loop's cycle failed: the connection broke",
        cause: releaseFailure,
      },
    ]);

    expect(held.releases()).toBe(1);
    await comesAfter(made.takes, leadRetryMs);
  });

  test('a lead lost during the return fails the return, is told with it, and is given up with no pass', async () => {
    const returning = Promise.withResolvers<ReturnedJob[]>();
    const held = standInLock({ returnAbandoned: () => returning.promise });
    const made = standInLoop({ tries: [held] });
    await advance(0);
    expect(held.returns).toEqual([[]]);
    expect(held.releases()).toBe(0);

    made.loseLead('gone');
    await advance(0);
    const ended = "the lead's session ended before the jobs left running were returned: gone";
    expect(made.faults).toEqual([
      { where: 'lead', message: 'the lead of the queue was lost: gone' },
      {
        where: 'lead',
        message: `the jobs left running could not be returned to the queue: ${ended}`,
        cause: new Error(ended),
      },
    ]);
    expect(held.releases()).toBe(1);
    expect(made.lives()).toBe(0);
    await comesAfter(made.takes, leadRetryMs);

    returning.resolve([]);
    await advance(0);
    expect(made.faults).toHaveLength(2);
    expect(held.releases()).toBe(1);
  });

  test('a stop asked while the return is out waits for it, and gives the lead up once it answers, with no pass', async () => {
    const returning = Promise.withResolvers<ReturnedJob[]>();
    const held = standInLock({ returnAbandoned: () => returning.promise });
    const made = standInLoop({ tries: [held] });
    await advance(0);
    expect(held.returns).toEqual([[]]);

    const isStopped = stopOf(made.loop);
    await advance(0);
    expect(isStopped()).toBe(false);
    expect(held.releases()).toBe(0);

    returning.resolve([]);
    await advance(0);
    expect(isStopped()).toBe(true);
    expect(held.releases()).toBe(1);
    expect(made.lives()).toBe(0);
    expect(made.faults).toEqual([]);
  });
});

describe('leading', () => {
  test('a lead lost with an empty reason is told with the reason of an empty text', async () => {
    const made = await leading();

    made.loseLead('');
    await advance(0);
    expect(made.faults).toEqual([
      { where: 'lead', message: `the lead of the queue was lost: ${reasonOf('')}` },
    ]);
  });

  test('a nudge after a lost lead does not hurry the next try at the lead', async () => {
    const made = await leading();

    made.loseLead('gone');
    await advance(0);
    expect(made.held.releases()).toBe(1);

    made.loop.nudge();
    await advance(0);
    expect(made.takes()).toBe(1);
    await comesAfter(made.takes, leadRetryMs);
  });

  test('the loop does not lead from the moment its stop is asked', async () => {
    const made = await leading();

    void made.loop.stop();
    expect(made.loop.isLeading()).toBe(false);
    // The stop's steps run while the timers are still fake.
    await advance(0);
  });

  test('a read of the live runs that rejects is told, and the loop leads on to its next pass', async () => {
    const failure = new Error('the query was cancelled');
    const live = vi.fn<() => Promise<Run[]>>().mockRejectedValueOnce(failure).mockResolvedValue([]);
    const made = await leading({}, { live });
    expect(made.lives()).toBe(1);
    expect(made.faults).toEqual([
      {
        where: 'pass',
        message: 'the live runs could not be read: the query was cancelled',
        cause: failure,
      },
    ]);

    expect(made.loop.isLeading()).toBe(true);
    await comesAfter(made.lives, lookAgainMs);
    expect(made.faults).toHaveLength(1);
  });

  test('a lead that stops being held between passes, untold, is seen by the next pass', async () => {
    const made = await leading();
    expect(made.lives()).toBe(1);

    made.held.lose();
    await advance(0);
    expect(made.lives()).toBe(1);

    made.loop.nudge();
    await advance(0);
    expect(made.lives()).toBe(2);
    expect(made.loop.isLeading()).toBe(false);
    expect(made.held.releases()).toBe(1);
    expect(made.faults).toEqual([]);
    await comesAfter(made.takes, leadRetryMs);
  });
});
