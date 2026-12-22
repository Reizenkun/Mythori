import { reasonOf } from '../../../errors/index.ts';
import type {
  DispatcherTiming,
  FaultSink,
  JobRunner,
  Loop,
  LoopSetup,
  PassSetup,
  Term,
} from '../../types/dispatcher.ts';
import type { KindRegistry } from '../../types/kinds.ts';
import type { LeadLock, ReturnedJob } from '../../types/lead.ts';
import type { Queue } from '../../types/queue.ts';
import { announceLeft } from './job-left.ts';
import { newTerm, pass } from './pass/pass.ts';
import { unthrowing } from './run-job.ts';
import { createRest, STOP_MARGIN_MS, timingOf } from './timing.ts';
import { aborted, within } from './waits.ts';

/** What the loop does: a cycle takes the lead, returns the jobs left running, leads and drains. */
type Phase = 'seeking' | 'returning' | 'leading' | 'draining' | 'stopped';

// What the stop's fault says the loop was doing, by its phase. A loop that has stopped has ended,
// and its stop gives no fault.
const DOING: Readonly<Record<Phase, string>> = {
  seeking: 'taking the lead',
  returning: 'returning the jobs left running',
  leading: 'leading',
  draining: 'giving the lead up',
  stopped: 'stopped',
};

/** The lock a cycle took, and whether release() was called on it: the loop calls it once. */
interface Held {
  lock: LeadLock;
  isReleaseCalled: boolean;
}

/** A rest between two passes or two tries at the lead, which a nudge ends early. */
type Rest = ReturnType<typeof createRest>;

/** What the loop works with for its whole life, and the state its cycles and its stop share. */
interface LoopState {
  queue: Queue;
  registry: KindRegistry;
  timing: DispatcherTiming;
  /** Never throws. */
  onFault: FaultSink;
  /** A pass's setup but for whether it leads, which each cycle reads from its own lock. */
  passBase: Omit<PassSetup, 'isLeading'>;
  /** Served between passes: job ends, a lost lead, a nudge of the loop and its stop wake it. */
  passRest: Rest;
  /** Served before another try at the lead: only the stop wakes it. */
  retryRest: Rest;
  phase: Phase;
  isStopping: boolean;
  /** The current cycle's term, or the last one's between two cycles. */
  term: Term;
  /** The current term, after those before it that still have a job in hand. */
  terms: Term[];
  /** The current cycle's lock; null until its take gave one. */
  held: Held | null;
}

/** Gives the cycle's lock up, unless release() was already called on it. */
async function release(held: Held): Promise<void> {
  if (held.isReleaseCalled) {
    return;
  }
  // Set before the wait: a stop that comes meanwhile does not call it again.
  held.isReleaseCalled = true;
  await held.lock.release();
}

/** Whether the term may lead: no stop was asked, the term is not aborted, the lead is held. */
function mayLead(state: LoopState, term: Term, held: Held): boolean {
  return !state.isStopping && !term.abort.signal.aborted && held.lock.isHeld();
}

/**
 * Takes the lead for the term: its lock, or null when the cycle ends here. A lock that comes when
 * the term may no longer lead is given up at once.
 */
async function seek(state: LoopState, term: Term): Promise<Held | null> {
  state.phase = 'seeking';
  const onLost = (reason: string): void => {
    const message = `the lead of the queue was lost: ${reasonOf(reason)}`;
    state.onFault({ where: 'lead', message });
    term.abort.abort(new Error(message));
    state.passRest.nudge();
  };
  let lock: LeadLock | null;
  try {
    lock = await state.queue.takeLead(onLost);
  } catch (error) {
    const message = `the lead of the queue could not be taken: ${reasonOf(error)}`;
    state.onFault({ where: 'lead', message, cause: error });
    return null;
  }
  if (lock === null) {
    return null;
  }
  const held: Held = { lock, isReleaseCalled: false };
  state.held = held;
  if (!mayLead(state, term, held)) {
    await release(held);
    return null;
  }
  return held;
}

/**
 * Returns the jobs left running, in the lead's own session, but those this process still has a
 * work for, and announces that each left work. 'lead' when the term may lead after it, 'drain' when
 * it may not, and 'released' when the return failed and the lead was given up.
 */
async function returnLeft(
  state: LoopState,
  term: Term,
  held: Held,
): Promise<'lead' | 'drain' | 'released'> {
  state.phase = 'returning';
  let returned: ReturnedJob[];
  try {
    // Read at the call: no pass runs during a return, so no job joins busy meanwhile.
    returned = await held.lock.returnAbandoned([...state.passBase.busy]);
  } catch (error) {
    const message = `the jobs left running could not be returned to the queue: ${reasonOf(error)}`;
    state.onFault({ where: 'lead', message, cause: error });
    await release(held);
    return 'released';
  }
  // Before the term is asked whether it may lead: the jobs have left work either way.
  const { hub } = state.passBase.runner;
  for (const job of returned) {
    announceLeft({ hub, onFault: state.onFault }, job);
  }
  return mayLead(state, term, held) ? 'lead' : 'drain';
}

/** Passes until the term is aborted, with a rest between two. */
async function passUntilAborted(state: LoopState, term: Term, lock: LeadLock): Promise<void> {
  const setup: PassSetup = { ...state.passBase, isLeading: () => lock.isHeld() };
  while (!term.abort.signal.aborted) {
    await pass(setup, term);
    if (term.abort.signal.aborted) {
      return;
    }
    await state.passRest.rest(state.timing.lookAgainMs);
  }
}

/** What the fault of a term that did not drain says: the jobs still in hand, and the pass. */
function undrained(term: Term, hasReturned: boolean, limitMs: number, cause: string): string {
  const ids = [...term.inHand.keys()];
  if (ids.length === 0) {
    return `a pass had not returned ${limitMs} ms after ${cause}`;
  }
  const passing = hasReturned ? '' : ', and a pass had not returned';
  return `${ids.length} jobs were still in hand ${limitMs} ms after ${cause}: ${ids.join(', ')}${passing}`;
}

/**
 * Waits for the term's pass and then its jobs in hand, no longer than the drain limit, then gives
 * the lead up. A term that did not drain in time is a fault, and its jobs are left to end alone.
 */
async function drain(
  state: LoopState,
  term: Term,
  held: Held,
  passing: Promise<void>,
): Promise<void> {
  // Begun when the cycle sees the abort: the limit starts at the event it measures.
  state.phase = 'draining';
  // Read at that event: a stop that comes while a lost lead drains is not what the limit counts
  // from, and the fault stays the lost lead's.
  const isStopping = state.isStopping;
  let hasReturned = false;
  // The jobs are read once the pass has returned: it starts none after that.
  const drained = passing.then(() => {
    hasReturned = true;
    return Promise.all(term.inHand.values());
  });
  const { drainLimitMs } = state.timing;
  if (!(await within(drained, drainLimitMs))) {
    const cause = isStopping ? 'the stop' : 'the lead was lost';
    const message = undrained(term, hasReturned, drainLimitMs, cause);
    state.onFault({ where: isStopping ? 'stop' : 'lead', message });
  }
  await release(held);
}

/**
 * One cycle: takes the lead, returns the jobs left running, leads until the term is aborted, and
 * drains. It ends only when the lead was not taken, a step failed, the lead was lost, or a stop
 * was asked; the lead is given up on every way out.
 */
async function cycle(state: LoopState): Promise<void> {
  const term = newTerm(state.registry);
  state.term = term;
  state.terms = [...state.terms.filter((earlier) => earlier.inHand.size > 0), term];
  state.held = null;
  const held = await seek(state, term);
  if (held === null) {
    return;
  }
  const next = await returnLeft(state, term, held);
  if (next === 'released') {
    return;
  }
  let passing: Promise<void> = Promise.resolve();
  if (next === 'lead') {
    state.phase = 'leading';
    passing = passUntilAborted(state, term, held.lock);
    await Promise.race([passing, aborted(term.abort.signal)]);
  }
  await drain(state, term, held, passing);
}

/**
 * Waits for the jobs in hand of a term whose cycle failed, no longer than the drain limit, and
 * not for its pass, which may be what failed; jobs still in hand then are a fault. A term with no
 * job in hand is not waited for: its cycle may never have led. A run that rejects, which it never
 * should, is told as a fault with its job when it does, and is no longer counted as in hand.
 */
async function drainFailed(state: LoopState, term: Term): Promise<void> {
  if (term.inHand.size === 0) {
    return;
  }
  // Begun when the guard sees the failure: the limit starts at the event it measures.
  state.phase = 'draining';
  // Read at that event, as in drain: a stop asked during the wait does not make the fault its own.
  const isStopping = state.isStopping;
  const { drainLimitMs } = state.timing;
  // Read once. Each handler stays after the limit, so a later rejection is still told.
  const runs = [...term.inHand].map(([id, ended]) =>
    ended.catch((reason: unknown) => {
      // Taken out first: the run has ended, and the sink reads the term as it now stands.
      term.inHand.delete(id);
      const message = `job ${id}: its run rejected: ${reasonOf(reason)}`;
      state.onFault({ where: 'job', message, cause: reason, jobId: id });
    }),
  );
  if (!(await within(Promise.all(runs), drainLimitMs))) {
    // A failed cycle starts no pass after its failure: no pass is still out.
    const message = undrained(term, true, drainLimitMs, 'the cycle failed');
    state.onFault({ where: isStopping ? 'stop' : 'lead', message });
  }
}

/**
 * Runs one cycle. What it throws is a fault; the term is aborted, so that its jobs in hand hand
 * themselves back, and unless the cycle already called release() on its lock, those jobs are
 * waited for, no longer than the drain limit, and the lead is given up. Never rejects.
 */
async function guarded(state: LoopState): Promise<void> {
  try {
    await cycle(state);
  } catch (error) {
    const message = `the loop's cycle failed: ${reasonOf(error)}`;
    state.onFault({ where: 'lead', message, cause: error });
    const { term, held } = state;
    if (!term.abort.signal.aborted) {
      term.abort.abort(new Error(message));
    }
    if (held === null || held.isReleaseCalled) {
      return;
    }
    await drainFailed(state, term);
    // Through release(): a stop past its limit may have given the lead up during the wait.
    try {
      await release(held);
    } catch (releaseError) {
      const failed = `the lead could not be given up: ${reasonOf(releaseError)}`;
      state.onFault({ where: 'lead', message: failed, cause: releaseError });
    }
  }
}

/** Cycles until a stop is asked, with a rest after each cycle. Never rejects. */
async function loopUntilStopped(state: LoopState): Promise<void> {
  while (!state.isStopping) {
    await guarded(state);
    if (!state.isStopping) {
      await state.retryRest.rest(state.timing.leadRetryMs);
    }
  }
  state.phase = 'stopped';
}

/**
 * Asks the loop to stop and waits for its end, no longer than the drain limit and the margin.
 * A loop that has not ended by then is a fault, and its lead is given up here when nobody has
 * called release() on it, waited for no longer than the margin more. Never rejects.
 */
async function stopLoop(state: LoopState, ended: Promise<void>): Promise<void> {
  state.isStopping = true;
  state.term.abort.abort(new Error('the loop was stopped'));
  state.passRest.nudge();
  state.retryRest.nudge();
  const limitMs = state.timing.drainLimitMs + STOP_MARGIN_MS;
  if (await within(ended, limitMs)) {
    return;
  }
  const message = `the loop had not ended ${limitMs} ms after its stop: it was ${DOING[state.phase]}`;
  state.onFault({ where: 'stop', message });
  // Read after the wait: the lock is the one the cycle holds now.
  const { held } = state;
  if (held === null || held.isReleaseCalled) {
    return;
  }
  // The handler stays after the wait: a failure that comes later is still told.
  const releasing = release(held).catch((error: unknown) => {
    const failed = `the lead could not be given up: ${reasonOf(error)}`;
    state.onFault({ where: 'stop', message: failed, cause: error });
  });
  if (!(await within(releasing, STOP_MARGIN_MS))) {
    const late = `the lead had not been given up ${STOP_MARGIN_MS} ms after the stop's limit`;
    state.onFault({ where: 'stop', message: late });
  }
}

/**
 * Starts the loop that leads the queue: it takes the lead when no other program holds it, returns
 * the jobs left running, then passes until it stops or loses the lead, and tries again. The setup
 * is read once, here: a caller that changes it later does not change the loop. Throws timingOf's
 * TypeError before anything is taken.
 */
export function startLoop(setup: LoopSetup): Loop {
  const timing = timingOf(setup.timing);
  const { queue, control, registry, hub, limits, waiting, worker } = setup;
  const onFault = unthrowing(setup.onFault);
  const { leaseMs, abortLimitMs, limitsWaitMs, callLimitMs } = timing;
  const runner: JobRunner = { queue, hub, leaseMs, abortLimitMs, onFault };
  const passRest = createRest();
  const busy = new Set<number>();
  const state: LoopState = {
    queue,
    registry,
    timing,
    onFault,
    passBase: {
      queue,
      control,
      registry,
      runner,
      limits,
      waiting,
      limitsWaitMs,
      callLimitMs,
      worker,
      busy,
      nudge: passRest.nudge,
    },
    passRest,
    retryRest: createRest(),
    phase: 'seeking',
    isStopping: false,
    // Replaced by each cycle's own as it begins: the first begins before startLoop returns.
    term: newTerm(registry),
    terms: [],
    held: null,
  };
  const ended = loopUntilStopped(state);
  let stopping: Promise<void> | null = null;
  return {
    isLeading: () =>
      state.phase === 'leading' &&
      !state.term.abort.signal.aborted &&
      state.held?.lock.isHeld() === true,
    nudge: passRest.nudge,
    stop: () => {
      stopping ??= stopLoop(state, ended);
      return stopping;
    },
    inHand: () => state.terms.flatMap((term) => [...term.inHand.keys()]),
  };
}
