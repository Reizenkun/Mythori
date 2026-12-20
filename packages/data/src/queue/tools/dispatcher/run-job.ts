import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { EventPayload, StoredEventType } from '@mythori/shared/types/events.ts';
import { reasonOf } from '../../../errors/index.ts';
import type { EventHub } from '../../../events/index.ts';
import type { Fault, FaultSink, JobRun, JobRunner } from '../../types/dispatcher.ts';
import type { JobContext, JobKind, JobOutcome } from '../../types/kinds.ts';
import type { AttemptUsage, Claimed, FailOptions, HalfScopes, Queue } from '../../types/queue.ts';

/** How many attempts a job is given before its failure stands. */
export const MAX_ATTEMPTS = 3;

/** Why a job whose answer was cut off stands when its kind has nowhere to divide it. */
export const NOWHERE_TO_SPLIT = 'nowhere_to_split';

/** Why a job whose answer was cut off stands when its division could not be made. */
export const SPLIT_FAILED = 'split_failed';

// The class of a failure the work did not name: it threw, or its end could not be recorded.
const INTERNAL = 'internal';

// The class of a job whose answer was cut off: it is divided rather than tried again.
const TRUNCATED = 'truncated';

/** The failure an operation that could not record a job's end falls back to. */
interface Fallback {
  errorClass: string;
  reason?: string;
}

const INTERNAL_FALLBACK: Fallback = { errorClass: INTERNAL };
const SPLIT_FALLBACK: Fallback = { errorClass: TRUNCATED, reason: SPLIT_FAILED };

/** How the work ended: what it returned, copied, or what it threw; and whether it was aborted. */
type WorkEnd = ({ outcome: JobOutcome } | { thrown: unknown }) & { isAborted: boolean };

/**
 * One attempt at a job as the run holds it, copied from its caller at the call: a caller or a kind
 * that changes its own objects meanwhile does not change which attempt is recorded, or how.
 */
interface Attempt {
  queue: Queue;
  hub: EventHub;
  leaseMs: number;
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

function fault(attempt: Attempt, where: Fault['where'], what: string, error: unknown): void {
  const { id, kind, scope } = attempt.identity;
  const job = `job ${id} of kind ${kind}, scope ${JSON.stringify(scope)}`;
  attempt.onFault({
    where,
    message: `${job}: ${what}: ${reasonOf(error)}`,
    cause: error,
    jobId: id,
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

/** Publishes the stored event; one that is refused is a fault, and what was recorded stays. */
async function publish<T extends StoredEventType>(
  attempt: Attempt,
  type: T,
  payload: EventPayload<T>,
): Promise<void> {
  try {
    await attempt.hub.publish({
      workspaceId: attempt.workspaceId,
      channel: WORK_CHANNEL,
      type,
      payload,
    });
  } catch (error) {
    fault(attempt, 'event', `${type} was not stored`, error);
  }
}

/**
 * Moves the lease on every third of it while the job works. A beat that finds the job no longer
 * the attempt's aborts the lost signal; one that throws is a fault, and the job goes on. No beat
 * starts while the last one waits, so a database that does not answer is not asked again and
 * again. Gives the function that stops the beats.
 */
function beatWhileWorking(attempt: Attempt): () => void {
  let isBeating = false;
  const beat = async (): Promise<void> => {
    isBeating = true;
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
    }
  }, attempt.leaseMs / 3);
  return () => clearInterval(timer);
}

/** What the work returned, copied: a kind that changes it later does not change the record. */
function copied(outcome: JobOutcome): JobOutcome {
  const usage = outcome.usage === undefined ? undefined : { ...outcome.usage };
  return { ...outcome, usage };
}

async function work(attempt: Attempt, shouldHandBack: () => boolean): Promise<WorkEnd> {
  const { queue, claimed } = attempt;
  const context: JobContext = {
    claimed: { job: structuredClone(claimed.job), attemptId: claimed.attemptId },
    signal: attempt.signal,
    shouldHandBack,
    // The place is copied before the queue waits for the row: the kind may change it meanwhile.
    checkpoint: (where, write) => queue.checkpoint(claimed, { ...where }, write),
  };
  const stopBeating = beatWhileWorking(attempt);
  try {
    const outcome = copied(await attempt.kind.work(context));
    return { outcome, isAborted: attempt.signal.aborted };
  } catch (error) {
    return { thrown: error, isAborted: attempt.signal.aborted };
  } finally {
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
 * attempts rule. When that throws too, a second fault: the job stays running until its lease runs
 * out, and a claim takes it again.
 */
async function fallBack(
  attempt: Attempt,
  error: unknown,
  fallback: Fallback,
  usage: AttemptUsage | undefined,
): Promise<void> {
  fault(attempt, 'job', 'its end could not be recorded', error);
  const options = { retry: attempt.canRetry, reason: fallback.reason, usage };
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
  if (scopes === null) {
    const options = { retry: false, reason: NOWHERE_TO_SPLIT, usage };
    await guarded(attempt, () => failed(attempt, TRUNCATED, options), INTERNAL_FALLBACK, usage);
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

/** Records the job's end by what the work gave. */
async function recordEnd(attempt: Attempt, end: WorkEnd): Promise<void> {
  const { queue, claimed } = attempt;
  if ('thrown' in end) {
    // An aborted job is not a failure: it waits for the next claim.
    if (end.isAborted) {
      await guarded(attempt, () => queue.handBack(claimed), INTERNAL_FALLBACK, undefined);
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
    await guarded(attempt, () => queue.handBack(claimed, usage), INTERNAL_FALLBACK, usage);
    return;
  }
  if (outcome.errorClass === TRUNCATED) {
    await divided(attempt, usage);
    return;
  }
  const { errorClass } = outcome;
  const options = { retry: attempt.canRetry, usage };
  await guarded(attempt, () => failed(attempt, errorClass, options), INTERNAL_FALLBACK, usage);
}

/**
 * Runs one claimed job and records its end. Never rejects, for a runner and a run of their types.
 */
export async function runJob(runner: JobRunner, run: JobRun): Promise<void> {
  const attempt = attemptOf(runner, run);
  const shouldHandBack = run.shouldHandBack.bind(run);
  announce(attempt, 'job.started');
  try {
    await recordEnd(attempt, await work(attempt, shouldHandBack));
  } finally {
    announce(attempt, 'job.ended');
  }
}
