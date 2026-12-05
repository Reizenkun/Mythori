import { setTimeout as delay } from 'node:timers/promises';
import type { EventStore, HubEvent, NewEvent } from '../../../../events/index.ts';
import { EventHub } from '../../../../events/index.ts';
import type { Fault, FaultSink, JobRun } from '../../../types/dispatcher.ts';
import type { JobKind } from '../../../types/kinds.ts';
import type { Claimed } from '../../../types/queue.ts';

// How often until looks, and how long it looks before it gives up.
const UNTIL_POLL_MS = 5;
const UNTIL_LIMIT_MS = 5000;

// The job runs only send events: a read of them back is a mistake of the test.
function readNothing(): never {
  throw new Error('the job runs read no events back');
}

/**
 * A hub whose store keeps every stored event, in order, in `stored`, and whose listener keeps
 * every event sent, fleeting ones included, in `heard`. After refuse(error) the store refuses
 * each event with the error.
 */
export function recordingHub(): {
  hub: EventHub;
  stored: NewEvent[];
  heard: HubEvent[];
  refuse: (error: Error) => void;
} {
  const stored: NewEvent[] = [];
  const heard: HubEvent[] = [];
  let refusal: Error | null = null;
  const store: EventStore = {
    insert: async (event) => {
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
  return { hub, stored, heard, refuse };
}

/**
 * A list of faults and the sink that adds to it. A fault that comes after its test has ended goes
 * to that test's list, not to the next one's.
 */
export function faultList(): { faults: Fault[]; onFault: FaultSink } {
  const faults: Fault[] = [];
  return { faults, onFault: (fault) => faults.push(fault) };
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
