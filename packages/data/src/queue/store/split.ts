import { eq } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobs } from '../../database/index.ts';
import { SPLIT_REASON } from '../tools/split-reason.ts';
import type {
  AttemptUsage,
  Claimed,
  HalfScopes,
  Job,
  JobBasis,
  QueueStore,
} from '../types/queue.ts';
import { requeueIn } from './enqueue.ts';
import { costAdded, endAttempt, lockJob, owns, recordLost } from './ownership.ts';

/**
 * Whether the database keeps the scope as it is written: it refuses a null character, and the
 * driver writes every lone surrogate as the same replacement character, so two scopes that differ
 * only there would reach it as one.
 */
function isKeptAsWritten(scope: string): boolean {
  return !scope.includes('\u0000') && scope.isWellFormed();
}

/**
 * Throws unless each half has a scope of its own, apart from the job's, that the database keeps
 * as written: once the job is closed, a half of its own scope would be a second job of the whole,
 * and two equal halves would be one.
 */
function checkHalves(row: Job, scopes: HalfScopes): void {
  const [first, second] = scopes;
  const isKept = isKeptAsWritten(first) && isKeptAsWritten(second);
  const isDivided = first !== second && first !== row.scope && second !== row.scope;
  if (!(isKept && isDivided)) {
    const halves = `${JSON.stringify(first)} and ${JSON.stringify(second)}`;
    throw new Error(
      `job ${row.id} of scope ${JSON.stringify(row.scope)} cannot split into ${halves}: each ` +
        'half needs a scope of its own that the database keeps as written',
    );
  }
}

/** Queues one half of the job, as a requeue of its key would: the half's id. */
function requeueHalf(
  transaction: Transaction,
  row: Job,
  scope: string,
  createdAt: Date,
): Promise<number> {
  // A job asked to run again while it ran is split all the same: its halves start from the basis
  // that request gave. The queue writes only a JobBasis, or nothing, into both columns.
  const basis = (row.runAgain ? row.runAgainBasis : row.basis) as JobBasis | null;
  const half = {
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    kind: row.kind,
    scope,
    priority: row.priority,
    basis: basis ?? undefined,
  };
  return requeueIn(transaction, half, createdAt, { parentId: row.id, runId: row.runId });
}

/**
 * Closes the job as superseded and queues its two halves, while the attempt owns it: the halves'
 * ids, in the order of the scopes. A half whose key already has a standing job acts on that job as
 * a requeue does. Null when the attempt no longer owns the job: only what the attempt spent is
 * kept.
 */
export function split(
  store: QueueStore,
  claimed: Claimed,
  scopes: HalfScopes,
  usage?: AttemptUsage,
): Promise<[number, number] | null> {
  // Copied before any wait: a caller that changes its array meanwhile would otherwise have one
  // pair checked and another queued.
  const halves: HalfScopes = [scopes[0], scopes[1]];
  return store.db.transaction(async (transaction) => {
    const row = await lockJob(transaction, claimed.job.id);
    // Read once the row is locked, as in complete.
    const now = new Date(store.now());
    if (!owns(row, claimed)) {
      await recordLost(transaction, claimed, { at: now, usage });
      return null;
    }
    checkHalves(row, halves);
    // The halves take the job's place, a request to run it again included.
    await transaction
      .update(jobs)
      .set({
        status: 'superseded',
        closedReason: SPLIT_REASON,
        errorClass: null,
        leaseUntil: null,
        finishedAt: now,
        costUsd: costAdded(usage),
        runAgain: false,
        runAgainBasis: null,
      })
      .where(eq(jobs.id, row.id));
    // The attempt reported in order while it owned the job.
    await endAttempt(transaction, claimed, 'ok', { at: now, usage });
    const first = await requeueHalf(transaction, row, halves[0], now);
    const second = await requeueHalf(transaction, row, halves[1], now);
    return [first, second];
  });
}
