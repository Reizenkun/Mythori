import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { EventPayload, StoredEventType } from '@mythori/shared/types/events.ts';
import { reasonOf } from '../../../errors/index.ts';
import type { EventHub } from '../../../events/index.ts';
import type { Fault, FaultSink, JobRun, JobRunEnd, JobRunner } from '../../types/dispatcher.ts';
import type { JobContext, JobKind, JobOutcome } from '../../types/kinds.ts';
import type { AttemptUsage, Claimed, FailOptions, HalfScopes, Queue } from '../../types/queue.ts';

/** How many attempts a job is given before its failure stands. */
export const MAX_ATTEMPTS = 3;

/** At how many deaths in a row of its worker a claimed job is failed instead of begun. */
export const MAX_WORKER_DEATHS = 4;

/** From how many deaths in a row of its worker a job must run alone. */
export const ALONE_FROM_WORKER_DEATHS = 2;

// The class of a job failed for the deaths of its worker.
const WORKER_DIED = 'worker_died';

/** Why a job whose answer was cut off stands when its kind has nowhere to divide it. */
export const NOWHERE_TO_SPLIT = 'nowhere_to_split';

/** Why a job whose answer was cut off stands when its division could not be made. */
export const SPLIT_FAILED = 'split_failed';

/** The abort limit the loop gives its jobs. */
export const ABORT_LIMIT_MS = 10_000;

/**
 * How long a job's run waits for its stored event to be written: the pool's own 10 s wait for a
 * connection, and room for the insert.
 */
export const EVENT_WAIT_MS = 15_000;

/** What a fault says of a beat that has not answered when the next is due. */
export const HEARTBEAT_SILENT = 'its heartbeat has not answered';

// The class of a failure the work did not name: it threw, or its end could not be recorded.
const INTERNAL = 'internal';

// The class of a job whose answer was cut off: it is divided rather than tried again.
const TRUNCATED = 'truncated';

/** The failure an operation that could not record a job's end falls back to. */
interface Fallback {
  errorClass: string;
  reason?: string;
  /**
   * 'always': tried again whatever the attempt's number, as the fallback of a hand-back, which
   * never gives the job up. 'never': the failure stands. Absent: by the attempts rule.
   */
  retry?: 'always' | 'never';
  /** The failure is written in place of a hand-back: the job keeps its count of worker deaths. */
  keepsWorkerDeaths?: boolean;
}

const INTERNAL_FALLBACK: Fallback = { errorClass: INTERNAL };
const HAND_BACK_FALLBACK: Fallback = {
  errorClass: INTERNAL,
  retry: 'always',
  keepsWorkerDeaths: true,
};
const SPLIT_FALLBACK: Fallback = { errorClass: TRUNCATED, reason: SPLIT_FAILED };
const NOWHERE_FALLBACK: Fallback = {
  errorClass: TRUNCATED,
  reason: NOWHERE_TO_SPLIT,
  retry: 'never',
};

/**
 * How the work ended: what it returned, copied, or what it threw, and whether it was aborted;
 * given up, when it did not end within the runner's limit after its abort, with what resolves when
 * it ends; not started, when the job's signal was aborted before it; or not begun for its worker
 * deaths, when they reached MAX_WORKER_DEATHS, with their count.
 */
type WorkEnd =
  | (({ outcome: JobOutcome } | { thrown: unknown }) & { isAborted: boolean })
  | { isGivenUp: true; unheard: Promise<void> }
  | { isNotStarted: true }
  | { workerDeaths: number };

/**
 * One attempt at a job as the run holds it, copied from its caller at the call: a caller or a kind
 * that changes its own objects meanwhile does not change which attempt is recorded, or how.
 */
interface Attempt {
  queue: Queue;
  hub: EventHub;
  leaseMs: number;
  abortLimitMs: number;
  onFault: FaultSink;
  kind: JobKind;
  /** The run's own claim, which no caller and no kind holds: the queue's operations use it. */
  claimed: Claimed;
  identity: { id: number; kind: string; scope: string };
  workspaceId: string;
  /** Whether a failure may be tried again: fewer attempts than MAX_ATTEMPTS, this one counted. */
  canRetry: boolean;
  /** Aborted when the beat finds the attempt no longer owns the job. */
  lost: AbortController;
  /** The run's signal and the lost one: the job's own. */
  signal: AbortSignal;
}

/** The sink that drops what the given sink throws. */
export function unthrowing(sink: FaultSink): FaultSink {
  return (fault) => {
    try {
      sink(fault);
    } catch {
      // The sink broke its word: this fault is lost, and the run goes on to record the job's end.
    }
  };
}

function attemptOf(runner: JobRunner, run: JobRun): Attempt {
  const job = structuredClone(run.claimed.job);
  const lost = new AbortController();
  return {
    queue: runner.queue,
    hub: runner.hub,
    leaseMs: runner.leaseMs,
    abortLimitMs: runner.abortLimitMs,
    onFault: unthrowing(runner.onFault),
    kind: run.kind,
    claimed: { job, attemptId: run.claimed.attemptId },
    identity: { id: job.id, kind: job.kind, scope: job.scope },
    workspaceId: job.workspaceId,
    canRetry: job.attempts < MAX_ATTEMPTS,
    lost,
    signal: AbortSignal.any([run.signal, lost.signal]),
  };
}

/** The job as a fault names it. */
function named(attempt: Attempt): string {
  const { id, kind, scope } = attempt.identity;
  return `job ${id} of kind ${kind}, scope ${JSON.stringify(scope)}`;
}

function fault(attempt: Attempt, where: Fault['where'], what: string, error: unknown): void {
  attempt.onFault({
    where,
    message: `${named(attempt)}: ${what}: ${reasonOf(error)}`,
    cause: error,
    jobId: attempt.identity.id,
  });
}

/** Sends the fleeting event of the job's start or end; a listener that throws is a fault. */
function announce(attempt: Attempt, type: 'job.started' | 'job.ended'): void {
  try {
    attempt.hub.transient({
      workspaceId: attempt.workspaceId,
      channel: WORK_CHANNEL,
      type,
      payload: { ...attempt.identity },
    });
  } catch (error) {
    fault(attempt, 'event', `${type} was not sent`, error);
  }
}

/**
 * Publishes the stored event; one that is refused is a fault, and what was recorded stays. The run
 * waits for it EVENT_WAIT_MS at most: then a fault, and the event's later end is not heard.
 */
async function publish<T extends StoredEventType>(
  attempt: Attempt,
  type: T,
  payload: EventPayload<T>,
): Promise<void> {
  const late = Promise.withResolvers<'late'>();
  const timer = setTimeout(() => late.resolve('late'), EVENT_WAIT_MS);
  try {
    const published = attempt.hub.publish({
      workspaceId: attempt.workspaceId,
      channel: WORK_CHANNEL,
      type,
      payload,
    });
    // The race handles a rejection that comes after the limit: nothing else hears it.
    const end = await Promise.race([published.then(() => 'stored' as const), late.promise]);
    if (end === 'late') {
      const error = new Error('the store did not answer; the event may still be stored later');
      fault(attempt, 'event', `${type} was not published within ${EVENT_WAIT_MS} ms`, error);
    }
  } catch (error) {
    fault(attempt, 'event', `${type} was not published`, error);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Moves the lease on every third of it while the job works. A beat that finds the job no longer
 * the attempt's aborts the lost signal; one that throws is a fault, and the job goes on. No beat
 * starts while the last one waits, so a database that does not answer is not asked again and
 * again; a beat due meanwhile is a fault, once for the beat that waits. Gives the function that
 * stops the beats.
 */
function beatWhileWorking(attempt: Attempt): () => void {
  const beatMs = attempt.leaseMs / 3;
  let isBeating = false;
  // Whether the beat that waits was told as one that has not answered.
  let isSilenceTold = false;
  const beat = async (): Promise<void> => {
    isBeating = true;
    isSilenceTold = false;
    try {
      const owns = await attempt.queue.heartbeat(attempt.claimed, attempt.leaseMs);
      if (!owns) {
        const { id } = attempt.identity;
        attempt.lost.abort(new Error(`job ${id} no longer belongs to this attempt`));
      }
    } catch (error) {
      fault(attempt, 'job', 'its heartbeat failed', error);
    } finally {
      isBeating = false;
    }
  };
  const timer = setInterval(() => {
    if (!isBeating) {
      void beat();
    } else if (!isSilenceTold) {
      isSilenceTold = true;
      attempt.onFault({
        where: 'job',
        message: `${named(attempt)}: ${HEARTBEAT_SILENT} for ${Math.round(beatMs)} ms`,
        jobId: attempt.identity.id,
      });
    }
  }, beatMs);
  return () => clearInterval(timer);
}

/** What the work returned, copied: a kind that changes it later does not change the record. */
function copied(outcome: JobOutcome): JobOutcome {
  const usage = outcome.usage === undefined ? undefined : { ...outcome.usage };
  return { ...outcome, usage };
}

/**
 * What the work returned, copied, or what it threw: it never rejects. onEnd is called as the end
 * is taken, before any other step.
 */
async function workEnd(attempt: Attempt, context: JobContext, onEnd: () => void): Promise<WorkEnd> {
  try {
    const outcome = copied(await attempt.kind.work(context));
    return { outcome, isAborted: attempt.signal.aborted };
  } catch (error) {
    return { thrown: error, isAborted: attempt.signal.aborted };
  } finally {
    onEnd();
  }
}

/**
 * The limit on the work after its abort: a timer of the runner's limit starts when the job's
 * signal aborts, or at once when it already has. When the timer runs out, onReached is called and
 * reached resolves; disarm removes the listener and clears the timer.
 */
function abortLimit(
  attempt: Attempt,
  onReached: () => void,
): { reached: Promise<void>; disarm: () => void } {
  const { signal } = attempt;
  const reached = Promise.withResolvers<void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    timer = setTimeout(() => {
      onReached();
      reached.resolve();
    }, attempt.abortLimitMs);
  };
  if (signal.aborted) {
    arm();
  } else {
    signal.addEventListener('abort', arm, { once: true });
  }
  return {
    reached: reached.promise,
    disarm: () => {
      signal.removeEventListener('abort', arm);
      clearTimeout(timer);
    },
  };
}

async function work(attempt: Attempt, shouldHandBack: () => boolean): Promise<WorkEnd> {
  // A job stopped before its work began is not begun. No wait comes between this look and the
  // limit's arming below: an abort after it is heard there.
  if (attempt.signal.aborted) {
    return { isNotStarted: true };
  }
  // A job whose worker died again and again while it ran is not begun: it would likely kill this
  // worker too. Read from the run's own copy of the claim.
  const { workerDeaths } = attempt.claimed.job;
  if (workerDeaths >= MAX_WORKER_DEATHS) {
    return { workerDeaths };
  }
  const { queue, claimed } = attempt;
  // The work's checkpoints reach the queue only while the run waits for it: from the moment its
  // end is taken, or the limit's timer gives it up, each answers false without asking the queue.
  let isWaiting = true;
  const stopWaiting = (): void => {
    isWaiting = false;
  };
  const context: JobContext = {
    claimed: { job: structuredClone(claimed.job), attemptId: claimed.attemptId },
    signal: attempt.signal,
    shouldHandBack,
    // The place is copied before the queue waits for the row: the kind may change it meanwhile.
    checkpoint: (where, write) =>
      isWaiting ? queue.checkpoint(claimed, { ...where }, write) : Promise.resolve(false),
  };
  // Armed before the work is called: an abort in the work's first step starts the limit then.
  const stopBeating = beatWhileWorking(attempt);
  const limit = abortLimit(attempt, stopWaiting);
  try {
    const working = workEnd(attempt, context, stopWaiting);
    // Whichever ends first decides. A work given up goes on unheard: its end never rejects, what
    // it gives later is dropped, and only that it ended is told.
    const givenUp = limit.reached.then(
      (): WorkEnd => ({ isGivenUp: true, unheard: working.then(() => undefined) }),
    );
    return await Promise.race([working, givenUp]);
  } finally {
    // The timer is read here, after the wait: an abort during the wait may have started it.
    limit.disarm();
    stopBeating();
  }
}

/**
 * Fails the job and announces the failure when the attempt still owned it: as final only when the
 * job stands as failed.
 */
async function failed(attempt: Attempt, errorClass: string, options: FailOptions): Promise<void> {
  const end = await attempt.queue.fail(attempt.claimed, errorClass, options);
  if (end !== 'lost') {
    const isFinal = end === 'failed';
    await publish(attempt, 'job.failed', { ...attempt.identity, code: errorClass, isFinal });
  }
}

/**
 * After an operation that could not record the job's end: the fault, then one failure by the
 * fallback's rule: tried again always, as the stand-in of a hand-back, which never gives the job
 * up; never, as the stand-in of a failure that stands; or by the attempts rule when the fallback
 * names neither. When that throws too, a second fault: the job stays running until its lease runs
 * out, and a claim takes it again.
 */
async function fallBack(
  attempt: Attempt,
  error: unknown,
  fallback: Fallback,
  usage: AttemptUsage | undefined,
): Promise<void> {
  fault(attempt, 'job', 'its end could not be recorded', error);
  const { reason, keepsWorkerDeaths } = fallback;
  const options: FailOptions = {
    retry: fallback.retry === undefined ? attempt.canRetry : fallback.retry === 'always',
    usage,
    // A key the fallback does not name is left out, not passed as undefined.
    ...(reason === undefined ? {} : { reason }),
    ...(keepsWorkerDeaths === undefined ? {} : { keepsWorkerDeaths }),
  };
  try {
    await failed(attempt, fallback.errorClass, options);
  } catch (fallbackError) {
    fault(attempt, 'job', 'its failure could not be recorded either', fallbackError);
  }
}

async function guarded(
  attempt: Attempt,
  operation: () => Promise<unknown>,
  fallback: Fallback,
  usage: AttemptUsage | undefined,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    await fallBack(attempt, error, fallback, usage);
  }
}

/** A job whose answer was cut off: divided by its kind, or failed for good when it cannot be. */
async function divided(attempt: Attempt, usage: AttemptUsage | undefined): Promise<void> {
  let scopes: HalfScopes | null;
  try {
    scopes = attempt.kind.split?.(structuredClone(attempt.claimed.job)) ?? null;
  } catch (error) {
    await fallBack(attempt, error, SPLIT_FALLBACK, usage);
    return;
  }
  // A failure that cannot be recorded is tried once more as itself: tried again as a job, it would
  // make its paid call once more only to be cut off again.
  if (scopes === null) {
    const options = { retry: false, reason: NOWHERE_TO_SPLIT, usage };
    await guarded(attempt, () => failed(attempt, TRUNCATED, options), NOWHERE_FALLBACK, usage);
    return;
  }
  await guarded(
    attempt,
    async () => {
      const halves = await attempt.queue.split(attempt.claimed, scopes, usage);
      if (halves !== null) {
        await publish(attempt, 'job.split', { id: attempt.identity.id, halves });
      }
    },
    SPLIT_FALLBACK,
    usage,
  );
}

/**
 * A job whose work did not end within the runner's limit after its abort: a fault with who aborted
 * it as its error, then the job handed back if it is still this attempt's. The fault comes first,
 * as the hand-back may wait for a lock or a connection, so it says what is to be done, not what
 * was: when the hand-back throws, the fallback's own lines follow it.
 */
async function givenUp(attempt: Attempt): Promise<void> {
  const { queue, claimed } = attempt;
  const what =
    `its work did not end within ${attempt.abortLimitMs} ms of its abort; ` +
    "the job is to be handed back if it is still this attempt's, " +
    'and what its work answers or spends later is dropped';
  fault(attempt, 'job', what, attempt.signal.reason);
  await guarded(attempt, () => queue.handBack(claimed), HAND_BACK_FALLBACK, undefined);
}

/**
 * Whether what the work threw after its abort is the abort itself: the signal's reason, as
 * throwIfAborted and fetch throw it, compared as the same value, so that a reason of NaN is itself;
 * or an Error named AbortError, as Node's own functions throw it. A value that throws when it is
 * read is not.
 */
function isAbortOf(thrown: unknown, signal: AbortSignal): boolean {
  try {
    return (
      Object.is(thrown, signal.reason) || (thrown instanceof Error && thrown.name === 'AbortError')
    );
  } catch {
    return false;
  }
}

/** Why a reason the work gave is not one a job can stand with, or null when it is. */
function refusalOf(reason: unknown): string | null {
  if (typeof reason !== 'string') {
    return 'it is not text';
  }
  if (reason.includes('\u0000')) {
    return 'it holds a null character';
  }
  return reason.trim() === '' ? 'it is blank' : null;
}

/**
 * The reason the work gave for its failure, as an option of the failure. One the store would
 * refuse is left out, or the job would end with the fallback's class in place of its own: a fault
 * says why, and does not show the reason.
 */
function reasonOption(attempt: Attempt, reason: string | undefined): Pick<FailOptions, 'reason'> {
  if (reason === undefined) {
    return {};
  }
  const refusal = refusalOf(reason);
  if (refusal === null) {
    return { reason };
  }
  const what = 'the reason its work gave for the failure is left out';
  fault(attempt, 'job', what, new TypeError(refusal));
  return {};
}

/** Records the job's end by what the work gave. */
async function recordEnd(attempt: Attempt, end: WorkEnd): Promise<void> {
  const { queue, claimed } = attempt;
  // A job stopped before its work began waits for the next claim, with nothing spent.
  if ('isNotStarted' in end) {
    await guarded(attempt, () => queue.handBack(claimed), HAND_BACK_FALLBACK, undefined);
    return;
  }
  // A job not begun for the deaths of its worker stands as failed, with their count. A failure
  // that cannot be recorded is tried once more as itself: a failure tried again would queue the
  // job with its count started over, to kill a worker again.
  if ('workerDeaths' in end) {
    const reason = `its worker died ${end.workerDeaths} times in a row while it ran`;
    const options = { retry: false, reason };
    const fallback: Fallback = { errorClass: WORKER_DIED, reason, retry: 'never' };
    await guarded(attempt, () => failed(attempt, WORKER_DIED, options), fallback, undefined);
    return;
  }
  if ('isGivenUp' in end) {
    await givenUp(attempt);
    return;
  }
  if ('thrown' in end) {
    // An aborted job is not a failure: it waits for the next claim. A throw that is not the abort
    // itself is told, as it may hide a fault of the work's own.
    if (end.isAborted) {
      if (!isAbortOf(end.thrown, attempt.signal)) {
        fault(attempt, 'job', 'its work threw after it was aborted', end.thrown);
      }
      await guarded(attempt, () => queue.handBack(claimed), HAND_BACK_FALLBACK, undefined);
      return;
    }
    fault(attempt, 'job', 'its work threw', end.thrown);
    const options = { retry: attempt.canRetry };
    await guarded(attempt, () => failed(attempt, INTERNAL, options), INTERNAL_FALLBACK, undefined);
    return;
  }
  const { outcome } = end;
  const { usage } = outcome;
  if (outcome.kind === 'done') {
    const { write } = outcome;
    await guarded(attempt, () => queue.complete(claimed, write, usage), INTERNAL_FALLBACK, usage);
    return;
  }
  if (outcome.kind === 'handBack' || end.isAborted) {
    await guarded(attempt, () => queue.handBack(claimed, usage), HAND_BACK_FALLBACK, usage);
    return;
  }
  if (outcome.errorClass === TRUNCATED) {
    await divided(attempt, usage);
    return;
  }
  const { errorClass, reason } = outcome;
  const options = { retry: attempt.canRetry, usage, ...reasonOption(attempt, reason) };
  await guarded(attempt, () => failed(attempt, errorClass, options), INTERNAL_FALLBACK, usage);
}

/**
 * Runs one claimed job and records its end; tells the loop when a work it gave up has ended.
 * Never rejects, for a runner and a run of their types.
 */
export async function runJob(runner: JobRunner, run: JobRun): Promise<JobRunEnd> {
  const attempt = attemptOf(runner, run);
  const shouldHandBack = run.shouldHandBack.bind(run);
  announce(attempt, 'job.started');
  try {
    const end = await work(attempt, shouldHandBack);
    await recordEnd(attempt, end);
    return { unheard: 'isGivenUp' in end ? end.unheard : null };
  } finally {
    announce(attempt, 'job.ended');
  }
}
