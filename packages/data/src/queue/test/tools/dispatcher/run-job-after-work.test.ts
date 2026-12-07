import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { EventHub } from '../../../../events/index.ts';
import type { Fault } from '../../../types/dispatcher.ts';
import type { JobContext, JobKind, JobOutcome } from '../../../types/kinds.ts';
import type { JobWrite, Queue } from '../../../types/queue.ts';
import {
  advance,
  callsOf,
  endless,
  faultList,
  givenUpFault,
  kindOf,
  LIMIT_MS,
  recordingHub,
  runner,
  runOf,
  standInClaimed,
  standInQueue,
  started,
} from './work-bench.ts';

const WHERE = { line: 40 };

const noWrite: JobWrite = async () => {};

let hub: EventHub;
let faults: Fault[];
let onFault: (fault: Fault) => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  ({ hub } = recordingHub());
  ({ faults, onFault } = faultList());
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A kind whose work keeps its context and then ends as the function gives: the test calls the
 * context later, as a task the work left behind would.
 */
function keepingContext(end: () => Promise<JobOutcome>): {
  kind: JobKind;
  context: () => JobContext;
} {
  let kept: JobContext | undefined;
  const kind = kindOf('stand-in', (context) => {
    kept = context;
    return end();
  });
  return {
    kind,
    context: () => {
      if (kept === undefined) {
        throw new Error('the work was not called');
      }
      return kept;
    },
  };
}

test('a work given up writes no checkpoint while its hand-back is pending', async () => {
  const handedBack = Promise.withResolvers<boolean>();
  const { queue, calls } = standInQueue({ handBack: () => handedBack.promise });
  const claimed = standInClaimed();
  const stop = new AbortController();
  const stopReason = new Error('the run was stopped');
  const work = keepingContext(endless);
  const run = started(
    runner(queue, hub, onFault),
    runOf(claimed, work.kind, { signal: stop.signal }),
  );

  stop.abort(stopReason);
  await advance(LIMIT_MS);
  try {
    expect(callsOf(calls, 'handBack')).toHaveLength(1);
    expect(run.isSettled()).toBe(false);
    expect(await work.context().checkpoint(WHERE, noWrite)).toBe(false);
  } finally {
    handedBack.resolve(true);
  }
  await advance(0);

  expect(run.isSettled()).toBe(true);
  expect(callsOf(calls, 'checkpoint')).toEqual([]);
  expect(faults).toEqual([givenUpFault(claimed.job.id, stopReason)]);
});

test.each<{ case: string; answers: Partial<Queue>; fails: number }>([
  { case: 'its hand-back was recorded', answers: {}, fails: 0 },
  {
    case: 'its hand-back and the fallback both threw',
    answers: {
      handBack: () => Promise.reject(new Error('the hand-back could not reach the database')),
      fail: () => Promise.reject(new Error('the failure could not reach the database')),
    },
    fails: 1,
  },
])('a work given up writes no checkpoint once $case', async ({ answers, fails }) => {
  const { queue, calls } = standInQueue(answers);
  const claimed = standInClaimed();
  const stop = new AbortController();
  const work = keepingContext(endless);
  const run = started(
    runner(queue, hub, onFault),
    runOf(claimed, work.kind, { signal: stop.signal }),
  );

  stop.abort(new Error('the run was stopped'));
  await advance(LIMIT_MS);
  expect(run.isSettled()).toBe(true);
  expect(callsOf(calls, 'handBack')).toHaveLength(1);
  expect(callsOf(calls, 'fail')).toHaveLength(fails);

  expect(await work.context().checkpoint(WHERE, noWrite)).toBe(false);
  expect(callsOf(calls, 'checkpoint')).toEqual([]);
});

test('a work whose own timer fires in the turn of the limit writes no checkpoint there', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const answers: Promise<boolean>[] = [];
  const kind = kindOf('stand-in', (context) => {
    stop.abort(new Error('the run was stopped'));
    // Set after the limit's own timer, for the same moment: it fires right after that one.
    setTimeout(() => answers.push(context.checkpoint(WHERE, noWrite)), LIMIT_MS);
    return endless();
  });
  const run = started(runner(queue, hub, onFault), runOf(claimed, kind, { signal: stop.signal }));

  // Both timers fire in one synchronous step: no step the run takes on the limit comes between.
  vi.advanceTimersByTime(LIMIT_MS);
  expect(answers).toHaveLength(1);
  expect(await answers[0]).toBe(false);
  await advance(0);

  expect(run.isSettled()).toBe(true);
  expect(callsOf(calls, 'checkpoint')).toEqual([]);
});

test('a work that returned writes no checkpoint while its end is recorded', async () => {
  const completed = Promise.withResolvers<'done'>();
  const { queue, calls } = standInQueue({ complete: () => completed.promise });
  const claimed = standInClaimed();
  const work = keepingContext(async () => ({ kind: 'done', write: noWrite }));
  const run = started(runner(queue, hub, onFault), runOf(claimed, work.kind));

  await advance(0);
  try {
    expect(callsOf(calls, 'complete')).toHaveLength(1);
    expect(run.isSettled()).toBe(false);
    expect(await work.context().checkpoint(WHERE, noWrite)).toBe(false);
  } finally {
    completed.resolve('done');
  }
  await advance(0);

  expect(run.isSettled()).toBe(true);
  expect(callsOf(calls, 'checkpoint')).toEqual([]);
});

test('a checkpoint while the work works reaches the queue, after its abort too', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const answers: boolean[] = [];
  const kind = kindOf('stand-in', async (context) => {
    answers.push(await context.checkpoint({ line: 40 }, noWrite));
    stop.abort(new Error('the run was stopped'));
    answers.push(await context.checkpoint({ line: 80 }, noWrite));
    return { kind: 'handBack' };
  });
  const run = started(runner(queue, hub, onFault), runOf(claimed, kind, { signal: stop.signal }));

  await advance(0);

  expect(run.isSettled()).toBe(true);
  expect(answers).toEqual([true, true]);
  expect(callsOf(calls, 'checkpoint')).toEqual([
    { operation: 'checkpoint', args: [claimed, { line: 40 }, noWrite] },
    { operation: 'checkpoint', args: [claimed, { line: 80 }, noWrite] },
  ]);
});
