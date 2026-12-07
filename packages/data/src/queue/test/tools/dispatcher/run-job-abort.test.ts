import { EventEmitter, once } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { EventHub, HubEvent, NewEvent } from '../../../../events/index.ts';
import { MAX_ATTEMPTS, runJob } from '../../../tools/dispatcher/run-job.ts';
import type { Fault, JobRun, JobRunEnd, JobRunner } from '../../../types/dispatcher.ts';
import type { JobKind, JobOutcome } from '../../../types/kinds.ts';
import type { AttemptUsage, Queue } from '../../../types/queue.ts';
import {
  faultList,
  kindOf,
  recordingHub,
  runOf,
  standInClaimed,
  standInQueue,
} from './work-bench.ts';

// A lease whose beats, a third of it apart, come every 100 ms of fake time.
const LEASE_MS = 300;
// How long a work may go on after its abort, in fake time.
const LIMIT_MS = 1000;
const USAGE: AttemptUsage = { modelId: 'model-a', outputTokens: 450, costUsd: 0.125 };

let hub: EventHub;
let stored: NewEvent[];
let heard: HubEvent[];
let faults: Fault[];
let onFault: (fault: Fault) => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  ({ hub, stored, heard } = recordingHub());
  ({ faults, onFault } = faultList());
});

afterEach(() => {
  vi.useRealTimers();
});

function runner(queue: Queue): JobRunner {
  return { queue, hub, leaseMs: LEASE_MS, abortLimitMs: LIMIT_MS, onFault };
}

/**
 * Starts the run; isSettled tells whether runJob has resolved, and ended what it resolved to,
 * undefined until then.
 */
function started(
  jobRunner: JobRunner,
  run: JobRun,
): { isSettled: () => boolean; ended: () => JobRunEnd | undefined } {
  let isSettled = false;
  let ended: JobRunEnd | undefined;
  void runJob(jobRunner, run).then((end) => {
    isSettled = true;
    ended = end;
  });
  return { isSettled: () => isSettled, ended: () => ended };
}

/** Moves fake time on, then lets every step that waits for no timer be taken. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // The queue's answers and the run's steps after them wait for no timer: one turn takes them all.
  await turn();
}

// The calls the stand-in queue kept.
type QueueCalls = ReturnType<typeof standInQueue>['calls'];

function callsOf(calls: QueueCalls, operation: keyof Queue): QueueCalls {
  return calls.filter((call) => call.operation === operation);
}

function heardTypes(): string[] {
  return heard.map((event) => event.type);
}

/** A work that never ends: it does not hear its signal. */
function endless(): Promise<JobOutcome> {
  return new Promise<JobOutcome>(() => {});
}

/** The fault of a job given up: the limit and what is dropped, and who aborted it as its cause. */
function givenUpFault(jobId: number, cause: unknown): Fault {
  const message = expect.stringContaining(
    `its work did not end within ${LIMIT_MS} ms of its abort; ` +
      "the job is to be handed back if it is still this attempt's, " +
      'and what its work answers or spends later is dropped',
  );
  return { where: 'job', message, cause, jobId };
}

/** Every rejection nobody handled while the test's function ran, heard after two turns. */
async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    await run();
    // A rejection nobody handles is told after the turn it was made in.
    await turn();
    await turn();
  } finally {
    process.off('unhandledRejection', onRejection);
  }
  return rejections;
}

test('a work that ignores its stop is given up after the limit, and its beats stop', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const stopReason = new Error('the run was stopped');
  const run = started(
    runner(queue),
    runOf(claimed, kindOf('stand-in', endless), { signal: stop.signal }),
  );

  await advance(250);
  expect(callsOf(calls, 'heartbeat')).toHaveLength(2);
  stop.abort(stopReason);
  await advance(LIMIT_MS - 1);
  expect(run.isSettled()).toBe(false);
  expect(callsOf(calls, 'handBack')).toEqual([]);
  await advance(1);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(faults).toEqual([givenUpFault(claimed.job.id, stopReason)]);
  expect(faults[0]?.message.endsWith(stopReason.message)).toBe(true);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
  expect(stored).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  const beats = callsOf(calls, 'heartbeat').length;
  await advance(10 * LEASE_MS);
  expect(callsOf(calls, 'heartbeat')).toHaveLength(beats);
});

test('a limit the caller changes after the call does not move the give-up', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const jobRunner = runner(queue);
  const run = started(
    jobRunner,
    runOf(claimed, kindOf('stand-in', endless), { signal: stop.signal }),
  );

  jobRunner.abortLimitMs = 10 * LIMIT_MS;
  stop.abort(new Error('the run was stopped'));
  await advance(LIMIT_MS);
  expect(run.isSettled()).toBe(true);
  expect(callsOf(calls, 'handBack')).toHaveLength(1);
});

test('a work that ends within the limit after its abort is handed back with what it spent', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const end = Promise.withResolvers<JobOutcome>();
  const run = started(
    runner(queue),
    runOf(
      claimed,
      kindOf('stand-in', () => end.promise),
      { signal: stop.signal },
    ),
  );

  stop.abort(new Error('the run was stopped'));
  await advance(500);
  end.resolve({ kind: 'handBack', usage: USAGE });
  await advance(0);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed, USAGE] }]);
  expect(faults).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  await advance(2 * LIMIT_MS);
  expect(callsOf(calls, 'handBack')).toHaveLength(1);
});

test('a work whose signal was aborted before it started is not called: the job is handed back', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  stop.abort(new Error('the run was stopped'));
  let isCalled = false;
  const kind = kindOf('stand-in', () => {
    isCalled = true;
    return endless();
  });
  const run = started(runner(queue), runOf(claimed, kind, { signal: stop.signal }));

  await advance(0);
  expect(run.isSettled()).toBe(true);

  expect(isCalled).toBe(false);
  expect(calls).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(faults).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test.each<{ case: string; late: (end: PromiseWithResolvers<JobOutcome>) => void }>([
  {
    case: 'answers done with what it spent',
    late: (end) => end.resolve({ kind: 'done', write: async () => {}, usage: USAGE }),
  },
  { case: 'rejects', late: (end) => end.reject(new Error('the late work broke')) },
])('a work given up that later $case is not heard', async ({ late }) => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const end = Promise.withResolvers<JobOutcome>();
  const kind = kindOf('stand-in', () => end.promise);

  const rejections = await unhandledDuring(async () => {
    const run = started(runner(queue), runOf(claimed, kind, { signal: stop.signal }));
    stop.abort(new Error('the run was stopped'));
    await advance(LIMIT_MS);
    expect(run.isSettled()).toBe(true);
    const callsAtGiveUp = calls.length;
    const faultsAtGiveUp = faults.length;

    late(end);
    await advance(0);

    expect(calls).toHaveLength(callsAtGiveUp);
    expect(faults).toHaveLength(faultsAtGiveUp);
  });

  expect(rejections).toEqual([]);
});

test('an attempt that lost its job, whose work goes on, is given up after the limit', async () => {
  const { queue, calls } = standInQueue({
    heartbeat: async () => false,
    handBack: async () => false,
  });
  const claimed = standInClaimed();
  let signal: AbortSignal | undefined;
  const kind = kindOf('stand-in', (context) => {
    signal = context.signal;
    return endless();
  });
  const run = started(runner(queue), runOf(claimed, kind));

  await advance(LEASE_MS / 3);
  expect(signal?.aborted).toBe(true);
  await advance(LIMIT_MS - 1);
  expect(run.isSettled()).toBe(false);
  await advance(1);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(faults).toEqual([givenUpFault(claimed.job.id, signal?.reason)]);
  expect(faults[0]?.message.endsWith('no longer belongs to this attempt')).toBe(true);
  expect(faults[0]?.message).not.toContain('waits for the next claim');
  expect(stored).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test('a stopped job that was taken from its attempt meanwhile, whose work goes on', async () => {
  const { queue, calls } = standInQueue({
    heartbeat: async () => true,
    handBack: async () => false,
  });
  const claimed = standInClaimed();
  const stop = new AbortController();
  const stopReason = new Error('the run was stopped');
  const run = started(
    runner(queue),
    runOf(claimed, kindOf('stand-in', endless), { signal: stop.signal }),
  );

  stop.abort(stopReason);
  await advance(LIMIT_MS);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(faults).toEqual([givenUpFault(claimed.job.id, stopReason)]);
  expect(callsOf(calls, 'fail')).toEqual([]);
  expect(stored).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test.each<{ case: string; work: (stop: AbortController) => JobKind['work'] }>([
  {
    case: 'a throw after an abort',
    work: (stop) => async (context) => {
      stop.abort(new Error('the run was stopped'));
      context.signal.throwIfAborted();
      return { kind: 'handBack' };
    },
  },
  {
    case: 'a failure returned after an abort',
    work: (stop) => async () => {
      stop.abort(new Error('the run was stopped'));
      return { kind: 'failed', errorClass: 'model_error', usage: USAGE };
    },
  },
  {
    case: 'a work given up',
    work: (stop) => () => {
      stop.abort(new Error('the run was stopped'));
      return endless();
    },
  },
  {
    case: 'a hand-back returned with no abort',
    work: () => async () => ({ kind: 'handBack' }),
  },
])(
  '$case, whose hand-back throws at the last attempt: the job is tried again',
  async ({ work }) => {
    const handBackError = new Error('the hand-back could not reach the database');
    const { queue, calls } = standInQueue({ handBack: () => Promise.reject(handBackError) });
    const claimed = standInClaimed(MAX_ATTEMPTS);
    const stop = new AbortController();
    const run = started(
      runner(queue),
      runOf(claimed, kindOf('stand-in', work(stop)), { signal: stop.signal }),
    );

    await advance(LIMIT_MS);
    expect(run.isSettled()).toBe(true);

    const fails = callsOf(calls, 'fail');
    expect(fails).toHaveLength(1);
    expect(fails[0]?.args.slice(1)).toEqual(['internal', expect.objectContaining({ retry: true })]);
    expect(faults).toContainEqual(expect.objectContaining({ where: 'job', cause: handBackError }));
  },
);

test.each<{ case: string; thrown: (signal: AbortSignal) => Promise<never> }>([
  {
    case: "the signal's reason",
    thrown: async (signal) => {
      throw signal.reason;
    },
  },
  {
    // events.once rejects with an AbortError of Node's own, whose cause is the signal's reason.
    case: "Node's AbortError",
    thrown: async (signal) => {
      await once(new EventEmitter(), 'never', { signal });
      throw new Error('an event that is never sent came');
    },
  },
])('a work that throws $case after its abort is handed back, with no fault', async ({ thrown }) => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  const kind = kindOf('stand-in', async (context) => {
    stop.abort(new Error('the run was stopped'));
    return await thrown(context.signal);
  });
  const run = started(runner(queue), runOf(claimed, kind, { signal: stop.signal }));

  await advance(0);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(callsOf(calls, 'fail')).toEqual([]);
  expect(faults).toEqual([]);
});

/** A proxy whose every reading throws. */
function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

test.each<{ case: string; thrown: () => unknown }>([
  { case: 'a plain Error', thrown: () => new Error('the model service broke') },
  {
    case: 'a TimeoutError of its own timer',
    thrown: () => new DOMException('The operation timed out', 'TimeoutError'),
  },
  { case: 'a value that cannot be read', thrown: revokedProxy },
])(
  'a work that throws $case after its abort is handed back, with one fault',
  async ({ thrown }) => {
    const { queue, calls } = standInQueue();
    const claimed = standInClaimed();
    const stop = new AbortController();
    const value = thrown();
    const kind = kindOf('stand-in', async () => {
      stop.abort(new Error('the run was stopped'));
      throw value;
    });
    const run = started(runner(queue), runOf(claimed, kind, { signal: stop.signal }));

    await advance(0);
    expect(run.isSettled()).toBe(true);

    expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
    expect(callsOf(calls, 'fail')).toEqual([]);
    expect(faults).toHaveLength(1);
    // The cause is compared by identity alone: a proxy that cannot be read cannot be compared.
    expect(faults[0]?.cause).toBe(value);
    expect(faults[0]?.where).toBe('job');
    expect(faults[0]?.jobId).toBe(claimed.job.id);
    expect(faults[0]?.message).toContain(': its work threw after it was aborted: ');
    expect(stored).toEqual([]);
  },
);

test('a beat due while the last has not answered is a fault, once for each such beat', async () => {
  const answers: PromiseWithResolvers<boolean>[] = [];
  const { queue, calls } = standInQueue({
    heartbeat: () => {
      const answer = Promise.withResolvers<boolean>();
      answers.push(answer);
      return answer.promise;
    },
  });
  const claimed = standInClaimed();
  const end = Promise.withResolvers<JobOutcome>();
  const run = started(
    runner(queue),
    runOf(
      claimed,
      kindOf('stand-in', () => end.promise),
    ),
  );
  const silence: Fault = {
    where: 'job',
    message: `job ${claimed.job.id} of kind stand-in, scope "stand-in": its heartbeat has not answered for ${LEASE_MS / 3} ms`,
    jobId: claimed.job.id,
  };

  // Three beats' time: the first beat never answers, the second is due while it waits.
  await advance(LEASE_MS);
  expect(callsOf(calls, 'heartbeat')).toHaveLength(1);
  expect(faults).toEqual([silence]);

  answers[0]?.resolve(true);
  await advance(LEASE_MS / 3);
  expect(callsOf(calls, 'heartbeat')).toHaveLength(2);
  expect(faults).toEqual([silence]);
  await advance(LEASE_MS / 3);
  expect(faults).toEqual([silence, silence]);

  answers[1]?.resolve(true);
  end.resolve({ kind: 'handBack' });
  await advance(0);
  expect(run.isSettled()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('an attempt that lost its job, whose work throws on hearing it, hands back once', async () => {
  const { queue, calls } = standInQueue({
    heartbeat: async () => false,
    handBack: async () => false,
  });
  const claimed = standInClaimed();
  const kind = kindOf(
    'stand-in',
    (context) =>
      new Promise<JobOutcome>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(context.signal.reason), {
          once: true,
        });
      }),
  );
  const run = started(runner(queue), runOf(claimed, kind));

  await advance(LEASE_MS / 3);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(callsOf(calls, 'fail')).toEqual([]);
  expect(faults).toEqual([]);
  expect(stored).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test('a cut-off answer returned after a stop is handed back with what it spent, not divided', async () => {
  const { queue, calls } = standInQueue();
  const claimed = standInClaimed();
  const stop = new AbortController();
  let splits = 0;
  const kind = kindOf(
    'stand-in',
    async () => {
      stop.abort(new Error('the run was stopped'));
      return { kind: 'failed', errorClass: 'truncated', usage: USAGE };
    },
    {
      split: () => {
        splits += 1;
        return ['first half', 'second half'];
      },
    },
  );
  const run = started(runner(queue), runOf(claimed, kind, { signal: stop.signal }));

  await advance(0);
  expect(run.isSettled()).toBe(true);

  expect(callsOf(calls, 'handBack')).toEqual([{ operation: 'handBack', args: [claimed, USAGE] }]);
  expect(callsOf(calls, 'split')).toEqual([]);
  expect(callsOf(calls, 'fail')).toEqual([]);
  expect(splits).toBe(0);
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
    runner(queue),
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
    const run = started(runner(queue), runOf(standInClaimed(), kind, { signal: stop.signal }));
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
