import type { Run, RunControl } from '../../../../../runs/index.ts';
import { startLoop } from '../../../../tools/dispatcher/loop.ts';
import { createRegistry } from '../../../../tools/registry.ts';
import type { DispatcherTiming, Fault, FaultSink, Loop } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { Queue } from '../../../../types/queue.ts';
import { faultList, recordingHub, standInQueue } from '../work-bench.ts';

/** The timings of a stand-in loop where the row gives none. */
export const STAND_IN_TIMING = {
  leadRetryMs: 5_000,
  lookAgainMs: 1_000,
  drainLimitMs: 2_000,
  abortLimitMs: 100,
} satisfies Partial<DispatcherTiming>;

/**
 * What a stand-in lock does in place of the defaults: a return that answers 0, a release that
 * answers, held until lost or released.
 */
interface LockScript {
  returnAbandoned?: () => Promise<number>;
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
}

/**
 * One try at the lead: a lock, null for "another program leads", or a function for a try that
 * waits or fails.
 */
type Try = StandInLock | null | (() => Promise<LeadLock | null>);

// The stand-in of each lock standInLock made, so that loseLead also loses a lock a function gave.
const STAND_INS = new WeakMap<LeadLock, StandInLock>();

/** A lock of the lead that does what the script says, the defaults where it says nothing. */
export function standInLock(script: LockScript = {}): StandInLock {
  let released = 0;
  let isLost = false;
  const returns: number[][] = [];
  const lock: LeadLock = {
    isHeld: () => !isLost && (script.isHeld?.() ?? released === 0),
    returnAbandoned: (exceptIds = []) => {
      // Copied at the call: a caller that changes its list later does not change what was given.
      returns.push([...exceptIds]);
      return script.returnAbandoned?.() ?? Promise.resolve(0);
    },
    release: () => {
      released += 1;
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
  /** How many tries at the lead were made. */
  takes(): number;
  /** How many passes began: calls of control.live. */
  lives(): number;
  /** Loses the lock given last, then tells the loop the loss, as the real lock does. */
  loseLead(reason: string): void;
} {
  // Copied at the call: a row that changes its list later does not change the tries.
  const tries = [...more.tries];
  const live = more.live ?? (async () => []);
  const { faults, onFault } = faultList();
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
    hub: recordingHub().hub,
    limits: async () => ({}),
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
    standIn.lose();
    last.onLost(reason);
  };
  return { loop, faults, takes: () => taken, lives: () => lived, loseLead };
}
