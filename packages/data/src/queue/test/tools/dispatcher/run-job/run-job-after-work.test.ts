import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { EventHub, HubEvent, NewEvent } from '../../../../../events/index.ts';
import { EVENT_WAIT_MS } from '../../../../tools/dispatcher/run-job.ts';
import type { Fault } from '../../../../types/dispatcher.ts';
import type { JobContext, JobKind, JobOutcome } from '../../../../types/kinds.ts';
import type { JobWrite, Queue } from '../../../../types/queue.ts';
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
  unhandledDuring,
} from '../work-bench.ts';

const WHERE = { line: 40 };

const noWrite: JobWrite = async () => {};

// A work that fails at its first attempt: the run records the failure and stores its event.
const failing = kindOf('stand-in', async () => ({ kind: 'failed', errorClass: 'model_error' }));

let hub: EventHub;
let stored: NewEvent[];
let heard: HubEvent[];
let refuse: (error: Error) => void;
let hold: () => () => void;
let faults: Fault[];
let onFault: (fault: Fault) => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  ({ hub, stored, heard, refuse, hold } = recordingHub());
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

/** The fault of a stored event the run stopped waiting for: its type and the limit. */
function lateEventFault(jobId: number, type: string): Fault {
  const message = expect.stringContaining(`${type} was not published within ${EVENT_WAIT_MS} ms`);
  return { where: 'event', message, cause: expect.any(Error), jobId };
}

test('a failure whose event is not stored within the limit ends with a fault', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  hold();
  const run = started(runner(queue, hub, onFault), runOf(claimed, failing));

  await advance(0);
  expect(callsOf(calls, 'fail')).toHaveLength(1);
  await advance(EVENT_WAIT_MS - 1);
  expect(run.isSettled()).toBe(false);
  await advance(1);
  expect(run.isSettled()).toBe(true);

  expect(faults).toEqual([lateEventFault(claimed.job.id, 'job.failed')]);
  expect(heard.map((event) => event.type)).toEqual(['job.started', 'job.ended']);
  expect(stored).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

test.each<{ case: string; late: (release: () => void) => void; storedCount: number }>([
  { case: 'is stored', late: (release) => release(), storedCount: 1 },
  {
    case: 'is refused',
    late: (release) => {
      refuse(new Error('the event store broke'));
      release();
    },
    storedCount: 0,
  },
])('an event that $case after the limit is not heard', async ({ late, storedCount }) => {
  const { queue } = standInQueue();
  const claimed = standInClaimed();
  const release = hold();

  const rejections = await unhandledDuring(async () => {
    const run = started(runner(queue, hub, onFault), runOf(claimed, failing));
    await advance(0);
    await advance(EVENT_WAIT_MS);
    expect(run.isSettled()).toBe(true);
    expect(faults).toEqual([lateEventFault(claimed.job.id, 'job.failed')]);

    late(release);
    await advance(0);

    expect(stored).toHaveLength(storedCount);
    expect(faults).toHaveLength(1);
  });

  expect(rejections).toEqual([]);
});

test('an event stored in time ends the run with no fault and no timer left', async () => {
  const { queue } = standInQueue();
  const claimed = standInClaimed();
  const run = started(runner(queue, hub, onFault), runOf(claimed, failing));

  await advance(0);

  expect(run.isSettled()).toBe(true);
  expect(stored.map((event) => event.type)).toEqual(['job.failed']);
  expect(faults).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

test.each<{ case: string; isStopped: boolean; work: JobKind['work'] }>([
  { case: 'a work heard to its end', isStopped: false, work: async () => ({ kind: 'handBack' }) },
  { case: 'a job not begun', isStopped: true, work: endless },
])('$case leaves nothing unheard', async ({ isStopped, work }) => {
  const { queue } = standInQueue();
  const stop = new AbortController();
  if (isStopped) {
    stop.abort(new Error('the run was stopped'));
  }
  const run = started(
    runner(queue, hub, onFault),
    runOf(standInClaimed(), kindOf('stand-in', work), { signal: stop.signal }),
  );

  await advance(0);
  expect(run.isSettled()).toBe(true);
  expect(run.ended()).toEqual({ unheard: null });
});

test.each<{ case: string; late: (end: PromiseWithResolvers<JobOutcome>) => void }>([
  { case: 'resolves', late: (end) => end.resolve({ kind: 'handBack' }) },
  { case: 'rejects', late: (end) => end.reject(new Error('the late work broke')) },
])('a work given up that later $case is unheard until it ends', async ({ late }) => {
  const { queue } = standInQueue();
  const stop = new AbortController();
  const end = Promise.withResolvers<JobOutcome>();
  const kind = kindOf('stand-in', () => end.promise);
  let isEnded = false;

  const rejections = await unhandledDuring(async () => {
    const run = started(
      runner(queue, hub, onFault),
      runOf(standInClaimed(), kind, { signal: stop.signal }),
    );
    stop.abort(new Error('the run was stopped'));
    await advance(LIMIT_MS);
    expect(run.isSettled()).toBe(true);
    const unheard = run.ended()?.unheard;
    expect(unheard).toBeInstanceOf(Promise);
    void unheard?.then(() => {
      isEnded = true;
    });
    await advance(0);
    expect(isEnded).toBe(false);

    late(end);
    await advance(0);
  });

  expect(isEnded).toBe(true);
  expect(rejections).toEqual([]);
});
