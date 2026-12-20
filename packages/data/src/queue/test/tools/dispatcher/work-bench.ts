import { setTimeout as delay, setImmediate as turn } from 'node:timers/promises';
import { expect, vi } from 'vitest';
import type { EventStore, HubEvent, NewEvent } from '../../../../events/index.ts';
import { EventHub } from '../../../../events/index.ts';
import { HEARTBEAT_SILENT, runJob } from '../../../tools/dispatcher/run-job.ts';
import type { Fault, FaultSink, JobRun, JobRunEnd, JobRunner } from '../../../types/dispatcher.ts';
import type { JobKind, JobOutcome } from '../../../types/kinds.ts';
import type { Claimed, Job, Queue } from '../../../types/queue.ts';

// How often until looks, and how long it looks before it gives up.
const UNTIL_POLL_MS = 5;
const UNTIL_LIMIT_MS = 5000;

// The workspace and the attempt of the stand-in's job.
const STAND_IN_WORKSPACE = '00000000-0000-4000-8000-000000000001';
const STAND_IN_ATTEMPT = '00000000-0000-4000-8000-000000000002';

// The answers of the stand-in queue to an attempt that owns its job.
const OWNING_ANSWERS: Partial<Queue> = {
  heartbeat: async () => true,
  checkpoint: async () => true,
  handBack: async () => true,
  complete: async () => 'done',
  split: async () => [1, 2],
  fail: async (_claimed, _errorClass, options) => (options.retry ? 'queued' : 'failed'),
};

// The job runs only send events: a read of them back is a mistake of the test.
function readNothing(): never {
  throw new Error('the job runs read no events back');
}

/**
 * A hub whose store keeps every stored event, in order, in `stored`, and whose listener keeps
 * every event sent, fleeting ones included, in `heard`. After refuse(error) the store refuses
 * each event with the error. After hold() each insert waits until the function hold gave is
 * called, then goes on as the store answers at that time.
 */
export function recordingHub(): {
  hub: EventHub;
  stored: NewEvent[];
  heard: HubEvent[];
  refuse: (error: Error) => void;
  hold: () => () => void;
} {
  const stored: NewEvent[] = [];
  const heard: HubEvent[] = [];
  let refusal: Error | null = null;
  let held: Promise<void> | null = null;
  const store: EventStore = {
    insert: async (event) => {
      if (held !== null) {
        await held;
      }
      if (refusal !== null) {
        throw refusal;
      }
      stored.push(event);
      return { id: stored.length, createdAt: Date.now() };
    },
    page: readNothing,
    bounds: readNothing,
    prune: readNothing,
  };
  const hub = new EventHub(store);
  hub.subscribe((event) => {
    heard.push(event);
  });
  const refuse = (error: Error): void => {
    refusal = error;
  };
  const hold = (): (() => void) => {
    const released = Promise.withResolvers<void>();
    held = released.promise;
    return () => {
      held = null;
      released.resolve();
    };
  };
  return { hub, stored, heard, refuse, hold };
}

/**
 * A list of faults and the sink that adds to it. A fault that comes after its test has ended goes
 * to that test's list, not to the next one's.
 */
export function faultList(): { faults: Fault[]; onFault: FaultSink } {
  const faults: Fault[] = [];
  return { faults, onFault: (fault) => faults.push(fault) };
}

/** The faults other than a beat's silence: under a short lease a slow beat is told, and rightly. */
export function withoutSilence(faults: readonly Fault[]): Fault[] {
  return faults.filter((fault) => !fault.message.includes(`: ${HEARTBEAT_SILENT} for `));
}

/** Resolves once the check holds; throws with what it waited for when it does not within 5 s. */
export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = performance.now() + UNTIL_LIMIT_MS;
  while (!(await check())) {
    if (performance.now() >= deadline) {
      throw new Error(`waited ${UNTIL_LIMIT_MS} ms for ${what}`);
    }
    await delay(UNTIL_POLL_MS);
  }
}

/** A kind of the name whose work is the function, with its split or role when given. */
export function kindOf(
  name: string,
  work: JobKind['work'],
  more: Pick<JobKind, 'role' | 'split'> = {},
): JobKind {
  return { name, work, ...more };
}

/**
 * A gate that holds a job in its work: the work passes it and waits there until the test opens
 * it. isEntered tells the test that the work has come to the gate. Open it in a finally.
 */
export function gate(): { pass: () => Promise<void>; open: () => void; isEntered: () => boolean } {
  const opened = Promise.withResolvers<void>();
  let isEntered = false;
  return {
    pass: () => {
      isEntered = true;
      return opened.promise;
    },
    open: () => opened.resolve(),
    isEntered: () => isEntered,
  };
}

/**
 * A queue with no database: every call is kept in `calls`, in order, and gets the answer scripted
 * for its operation, else the answer of an attempt that owns its job.
 */
export function standInQueue(answers: Partial<Queue> = {}): {
  queue: Queue;
  calls: { operation: keyof Queue; args: readonly unknown[] }[];
} {
  const calls: ReturnType<typeof standInQueue>['calls'] = [];
  const scripted: Partial<Queue> = { ...OWNING_ANSWERS, ...answers };
  const operation = <K extends keyof Queue>(name: K): Queue[K] => {
    const called = (...args: unknown[]): unknown => {
      calls.push({ operation: name, args });
      const answer = scripted[name] as ((...given: unknown[]) => unknown) | undefined;
      if (answer === undefined) {
        throw new Error(`a job's run does not call ${name}`);
      }
      return answer(...args);
    };
    return called as Queue[K];
  };
  const queue: Queue = {
    enqueue: operation('enqueue'),
    requeue: operation('requeue'),
    claim: operation('claim'),
    heartbeat: operation('heartbeat'),
    checkpoint: operation('checkpoint'),
    handBack: operation('handBack'),
    complete: operation('complete'),
    split: operation('split'),
    fail: operation('fail'),
    cancel: operation('cancel'),
    counts: operation('counts'),
    anyActive: operation('anyActive'),
    takeLead: operation('takeLead'),
    returnAbandoned: operation('returnAbandoned'),
  };
  return { queue, calls };
}

/** A claim on a job of kind 'stand-in' with the attempts given, this one counted. */
export function standInClaimed(attempts = 1): Claimed {
  const job: Job = {
    id: 1,
    workspaceId: STAND_IN_WORKSPACE,
    projectId: null,
    runId: null,
    kind: 'stand-in',
    scope: 'stand-in',
    priority: 100,
    status: 'running',
    attemptId: STAND_IN_ATTEMPT,
    leaseUntil: new Date(0),
    attempts,
    errorClass: null,
    closedReason: null,
    basis: null,
    checkpoint: null,
    parentId: null,
    runAgain: false,
    runAgainBasis: null,
    costUsd: 0,
    createdAt: new Date(0),
    finishedAt: null,
  };
  return { job, attemptId: STAND_IN_ATTEMPT };
}

/** A run of the claimed job by the kind that is neither stopped nor paused, unless given. */
export function runOf(claimed: Claimed, kind: JobKind, more: Partial<JobRun> = {}): JobRun {
  return {
    claimed,
    kind,
    signal: new AbortController().signal,
    shouldHandBack: () => false,
    ...more,
  };
}

/** The stand-in runner's lease: its beats, a third of it apart, come every 100 ms of fake time. */
export const LEASE_MS = 300;

/** How long a work of the stand-in runner may go on after its abort, in fake time. */
export const LIMIT_MS = 1000;

/** The stand-in runner: the queue, the hub and the sink given, with its lease and its limit. */
export function runner(queue: Queue, hub: EventHub, onFault: FaultSink): JobRunner {
  return { queue, hub, leaseMs: LEASE_MS, abortLimitMs: LIMIT_MS, onFault };
}

/**
 * Starts the run; isSettled tells whether runJob has resolved, and ended what it resolved to,
 * undefined until then.
 */
export function started(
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
export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // The queue's answers and the run's steps after them wait for no timer: one turn takes them all.
  await turn();
}

// The calls the stand-in queue kept.
type QueueCalls = ReturnType<typeof standInQueue>['calls'];

/** The calls of the operation the stand-in queue kept, in order. */
export function callsOf(calls: QueueCalls, operation: keyof Queue): QueueCalls {
  return calls.filter((call) => call.operation === operation);
}

/** A work that never ends: it does not hear its signal. */
export function endless(): Promise<JobOutcome> {
  return new Promise<JobOutcome>(() => {});
}

/** The fault of a job given up: the limit and what is dropped, and who aborted it as its cause. */
export function givenUpFault(jobId: number, cause: unknown): Fault {
  const message = expect.stringContaining(
    `its work did not end within ${LIMIT_MS} ms of its abort; ` +
      "the job is to be handed back if it is still this attempt's, " +
      'and what its work answers or spends later is dropped',
  );
  return { where: 'job', message, cause, jobId };
}

/** Every rejection nobody handled while the test's function ran, heard after two turns. */
export async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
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
