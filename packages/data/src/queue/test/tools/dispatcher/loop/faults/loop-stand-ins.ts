import { expect } from 'vitest';
import type { HubEvent } from '../../../../../../events/index.ts';
import type { Run, RunControl } from '../../../../../../runs/index.ts';
import { startLoop } from '../../../../../tools/dispatcher/loop.ts';
import { createRegistry } from '../../../../../tools/registry.ts';
import type { DispatcherTiming, Fault, FaultSink, Loop } from '../../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../../types/kinds.ts';
import type { LeadLock, ReturnedJob } from '../../../../../types/lead.ts';
import type { Queue } from '../../../../../types/queue.ts';
import {
  advance,
  faultList,
  recordingHub,
  standInClaimed,
  standInQueue,
} from '../../work-bench.ts';

/** The timings of a stand-in loop where the row gives none. */
export const STAND_IN_TIMING = {
  leadRetryMs: 5_000,
  lookAgainMs: 1_000,
  drainLimitMs: 2_000,
  abortLimitMs: 100,
} satisfies Partial<DispatcherTiming>;

/** A running run of the stand-in job's workspace. */
export const RUN: Run = {
  id: 7,
  workspaceId: standInClaimed().job.workspaceId,
  projectId: null,
  state: 'running',
  scope: null,
  startedBy: '00000000-0000-4000-8000-000000000003',
  startedAt: new Date(0),
  endedAt: null,
  report: null,
};

// Why a return under way fails when the lead's release cuts it: the real lock's text.
const GIVEN_UP = 'the lead was given up before the jobs left running were returned';

/**
 * What a stand-in lock does in place of the defaults: a return that gives no job, a release that
 * answers, held until lost or released. A release, scripted or not, first ends a return under way
 * as the real lock's release does, with "the lead was given up before the jobs left running were
 * returned".
 */
interface LockScript {
  returnAbandoned?: () => Promise<ReturnedJob[]>;
  release?: () => Promise<void>;
  isHeld?: () => boolean;
}

/** A lead's lock the row drives and reads. */
interface StandInLock {
  lock: LeadLock;
  /** How many times release() was called. */
  releases(): number;
  /** The ids each call of returnAbandoned was given. */
  returns: number[][];
  /** Makes isHeld() answer false from now on. */
  lose(): void;
  /**
   * Ends the lock as the real one's lost session does: it is no longer held, and a return under
   * way rejects with "the lead's session ended before the jobs left running were returned: <reason>".
   */
  end(reason: string): void;
}

/**
 * One try at the lead: a lock, null for "another program leads", or a function for a try that
 * waits or fails.
 */
type Try = StandInLock | null | (() => Promise<LeadLock | null>);

// The stand-in of each lock standInLock made, so that loseLead also ends a lock a function gave.
const STAND_INS = new WeakMap<LeadLock, StandInLock>();

/**
 * The script's return as one that cut ends with its error while it is in flight. It settles once,
 * and onSettled is called then, however it settled; what the script's return does after that is
 * handled and dropped.
 */
function cuttable(
  answer: Promise<ReturnedJob[]>,
  onSettled: () => void,
): { done: Promise<ReturnedJob[]>; cut: (error: Error) => void } {
  const ended = Promise.withResolvers<ReturnedJob[]>();
  let isSettled = false;
  const settle = (how: () => void): void => {
    if (isSettled) {
      return;
    }
    isSettled = true;
    onSettled();
    how();
  };
  void answer.then(
    (returned) => settle(() => ended.resolve(returned)),
    (error: unknown) => settle(() => ended.reject(error)),
  );
  return { done: ended.promise, cut: (error) => settle(() => ended.reject(error)) };
}

/** A lock of the lead that does what the script says, the defaults where it says nothing. */
export function standInLock(script: LockScript = {}): StandInLock {
  let released = 0;
  let isLost = false;
  const returns: number[][] = [];
  // The cut of the return in flight: null before the first return and once the last has settled,
  // so that an end then leaves no rejected promise nobody awaits.
  let cutInFlight: ((error: Error) => void) | null = null;
  const lock: LeadLock = {
    isHeld: () => !isLost && (script.isHeld?.() ?? released === 0),
    returnAbandoned: (exceptIds = []) => {
      // Copied at the call: a caller that changes its list later does not change what was given.
      returns.push([...exceptIds]);
      const inFlight = cuttable(script.returnAbandoned?.() ?? Promise.resolve([]), () => {
        if (cutInFlight === inFlight.cut) {
          cutInFlight = null;
        }
      });
      cutInFlight = inFlight.cut;
      return inFlight.done;
    },
    release: () => {
      released += 1;
      // Cut before the release's own answer, as the real lock's release does.
      cutInFlight?.(new Error(GIVEN_UP));
      return script.release?.() ?? Promise.resolve();
    },
  };
  const standIn: StandInLock = {
    lock,
    releases: () => released,
    returns,
    lose: () => {
      isLost = true;
    },
    end: (reason) => {
      isLost = true;
      const reasonText = `the lead's session ended before the jobs left running were returned: ${reason}`;
      cutInFlight?.(new Error(reasonText));
    },
  };
  STAND_INS.set(lock, standIn);
  return standIn;
}

/** A run control whose live is the function given: a pass calls nothing else of it here. */
function standInControl(live: RunControl['live']): RunControl {
  const refused = (name: string) => async (): Promise<never> => {
    throw new Error(`the stand-in control does not answer ${name}`);
  };
  return {
    start: refused('start'),
    pause: refused('pause'),
    resume: refused('resume'),
    stop: refused('stop'),
    end: refused('end'),
    live,
    liveOf: refused('liveOf'),
  };
}

/**
 * A loop on stand-ins: work-bench's standInQueue with takeLead answering the tries in order, and
 * null once they run out; a control whose live answers no run unless one is given; the bench's
 * fault list, or the sink given in its place, which then leaves the list empty.
 */
export function standInLoop(more: {
  tries: readonly Try[];
  live?: () => Promise<Run[]>;
  queue?: Partial<Queue>;
  kinds?: readonly JobKind[];
  timing?: Partial<DispatcherTiming>;
  onFault?: FaultSink;
}): {
  loop: Loop;
  faults: Fault[];
  /** Every event the loop's hub sent. */
  heard: HubEvent[];
  /** How many tries at the lead were made. */
  takes(): number;
  /** How many passes began: calls of control.live. */
  lives(): number;
  /**
   * Ends the lock given last with the reason, which rejects a return under way, then tells the
   * loop the loss: the order of the real lock's lost session.
   */
  loseLead(reason: string): void;
} {
  // Copied at the call: a row that changes its list later does not change the tries.
  const tries = [...more.tries];
  const live = more.live ?? (async () => []);
  const { faults, onFault } = faultList();
  const { hub, heard } = recordingHub();
  let taken = 0;
  let lived = 0;
  // The lock the last try that gave one gave, and what that try was given to hear its loss with.
  let given: { lock: LeadLock; onLost: (reason: string) => void } | null = null;
  const takeLead: Queue['takeLead'] = async (onLost) => {
    const next = tries[taken] ?? null;
    taken += 1;
    const lock = typeof next === 'function' ? await next() : (next?.lock ?? null);
    if (lock !== null) {
      given = { lock, onLost };
    }
    return lock;
  };
  const loop = startLoop({
    queue: standInQueue({ ...more.queue, takeLead }).queue,
    control: standInControl(() => {
      lived += 1;
      return live();
    }),
    registry: createRegistry(more.kinds ?? []),
    hub,
    limits: async () => ({}),
    waiting: async () => [],
    worker: 'loop',
    onFault: more.onFault ?? onFault,
    timing: { ...STAND_IN_TIMING, ...more.timing },
  });
  const loseLead = (reason: string): void => {
    const last = given;
    if (last === null) {
      throw new Error('no try at the lead has given a lock');
    }
    const standIn = STAND_INS.get(last.lock);
    if (standIn === undefined) {
      throw new Error('the lock given last was not made by standInLock');
    }
    standIn.end(reason);
    last.onLost(reason);
  };
  return { loop, faults, heard, takes: () => taken, lives: () => lived, loseLead };
}

/** A loop that leads on a stand-in lock of the script, settled after its start, and that lock. */
export async function leading(
  script: LockScript = {},
  more: Omit<Parameters<typeof standInLoop>[0], 'tries'> = {},
) {
  const held = standInLock(script);
  const made = standInLoop({ ...more, tries: [held] });
  await advance(0);
  expect(made.loop.isLeading()).toBe(true);
  return { ...made, held };
}

/** Asks the loop to stop; the function given back tells whether the stop has resolved. */
export function stopOf(loop: Loop): () => boolean {
  let isStopped = false;
  void loop.stop().then(() => {
    isStopped = true;
  });
  return () => isStopped;
}
