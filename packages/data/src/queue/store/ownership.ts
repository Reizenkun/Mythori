import { and, type Column, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { jobAttempts, jobs } from '../../database/index.ts';
import type { AttemptEnd, AttemptUsage, Claimed, Job } from '../types/queue.ts';

/**
 * How long an operation waits for a job's row before it gives up with PostgreSQL's error 55P03.
 * Without a limit, a transaction that holds the row and never ends would hold every operation on
 * the job, and the worker behind it, for ever, with nothing on the screen.
 */
export const LOCK_WAIT_LIMIT_MS = 5000;

/**
 * Limits each wait for a lock in the rest of the transaction, the caller's write included; the
 * setting ends with the transaction.
 */
export async function limitLockWait(transaction: Transaction): Promise<void> {
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local lock_timeout = ${LOCK_WAIT_LIMIT_MS}`));
}

/**
 * The job's row, locked until the transaction ends, with the wait for it limited; undefined when
 * the job is gone.
 */
export async function lockJob(transaction: Transaction, jobId: number): Promise<Job | undefined> {
  await limitLockWait(transaction);
  const [row] = await transaction.select().from(jobs).where(eq(jobs.id, jobId)).for('update');
  return row;
}

/** Whether the attempt owns the job: the job is there, running, under the attempt's id. */
export function owns(row: Job | undefined, claimed: Claimed): row is Job {
  if (row === undefined) {
    return false;
  }
  const isRunning = row.status === 'running';
  return isRunning && row.attemptId === claimed.attemptId;
}

/** The job's cost with what the attempt spent added, summed by the database. */
export function costAdded(usage: AttemptUsage | undefined): SQL {
  return sql`${jobs.costUsd} + ${usage?.costUsd ?? 0}`;
}

/** The attempt's columns of what it spent: a field the usage leaves out is written empty. */
function usageColumns(usage: AttemptUsage = {}) {
  return {
    serviceId: usage.serviceId ?? null,
    modelId: usage.modelId ?? null,
    inputTokens: usage.inputTokens ?? null,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    costUsd: usage.costUsd ?? null,
    calls: usage.calls ?? null,
    unreadable: usage.unreadable ?? null,
    repaired: usage.repaired ?? null,
  };
}

/** Ends the record of the attempt that owns its job: its status, when, its error, what it spent. */
export async function endAttempt(
  transaction: Transaction,
  claimed: Claimed,
  status: 'ok' | 'error',
  end: AttemptEnd,
): Promise<void> {
  await transaction
    .update(jobAttempts)
    .set({
      status,
      endedAt: end.at,
      errorClass: end.errorClass ?? null,
      ...usageColumns(end.usage),
    })
    .where(eq(jobAttempts.attemptId, claimed.attemptId));
}

/** The attempt's record while no operation of its own has ended it: the one a late word writes. */
function lostRecord(claimed: Claimed): SQL | undefined {
  return and(
    eq(jobAttempts.attemptId, claimed.attemptId),
    inArray(jobAttempts.status, ['running', 'discarded']),
  );
}

/**
 * Writes the error a later word names on a lost attempt's record that already holds its cost:
 * what the attempt spent stays as recorded, and its cost reached the job once.
 */
async function keepLateError(
  transaction: Transaction,
  claimed: Claimed,
  errorClass: string | undefined,
): Promise<void> {
  if (errorClass === undefined) {
    return;
  }
  await transaction
    .update(jobAttempts)
    .set({ errorClass })
    .where(and(lostRecord(claimed), isNotNull(jobAttempts.costUsd)));
}

/**
 * Keeps what an attempt that lost its job spent: its record ends as discarded, and its cost goes
 * to the job when the job is still there. Once the record holds a cost, a later word writes only
 * the error it names. An error the record already holds stays unless the end names one.
 */
export async function recordLost(
  transaction: Transaction,
  claimed: Claimed,
  end: AttemptEnd,
): Promise<void> {
  // A late word that brings no usage leaves what an earlier one recorded: an attempt whose model
  // has no known price keeps no cost, so the guard below lets a later word through.
  const spent = end.usage === undefined ? {} : usageColumns(end.usage);
  // Only a record no operation of its own has ended, and only while it holds no cost: a late
  // answer that comes twice would otherwise add its cost to the job twice.
  const recorded = await transaction
    .update(jobAttempts)
    .set({
      status: 'discarded',
      errorClass: sql`coalesce(${end.errorClass ?? null}, ${jobAttempts.errorClass})`,
      endedAt: end.at,
      ...spent,
    })
    .where(and(lostRecord(claimed), isNull(jobAttempts.costUsd)))
    .returning({ attemptId: jobAttempts.attemptId });
  if (recorded.length === 0) {
    await keepLateError(transaction, claimed, end.errorClass);
    return;
  }
  await transaction
    .update(jobs)
    .set({ costUsd: costAdded(end.usage) })
    .where(eq(jobs.id, claimed.job.id));
}

/**
 * Each column a job asked to run again starts over, with the value it starts over with, read from
 * the job's own row; write gives what is set.
 */
function startOver(write: (column: Column, value: SQL) => SQL) {
  return {
    basis: write(jobs.basis, sql`${jobs.runAgainBasis}`),
    checkpoint: write(jobs.checkpoint, sql`null`),
    errorClass: write(jobs.errorClass, sql`null`),
    closedReason: write(jobs.closedReason, sql`null`),
    finishedAt: write(jobs.finishedAt, sql`null`),
    // The run asked for is a new one: the deaths of the workers of the run it replaces end there.
    workerDeaths: write(jobs.workerDeaths, sql`0`),
  };
}

/** The columns a job asked to run again starts over with; the mark goes with them. */
export function startedOver() {
  return { ...startOver((_column, value) => value), runAgain: false, runAgainBasis: null };
}

/**
 * The same columns for a row that may not carry the mark: each is its start-over value when the
 * row is marked and the column itself when it is not. The mark is cleared either way.
 */
export function startedOverWhenAsked() {
  const whenAsked = (column: Column, value: SQL): SQL =>
    sql`case when ${jobs.runAgain} then ${value} else ${column} end`;
  return { ...startOver(whenAsked), runAgain: false, runAgainBasis: null };
}

/**
 * Queues the job again when it was asked to run again while it ran, from the basis that request
 * gave: true when it did. The row is the one read under its lock in this transaction.
 */
export async function runAgain(transaction: Transaction, row: Job): Promise<boolean> {
  if (!row.runAgain) {
    return false;
  }
  // The same start a requeue gives a job that is not running; what the job has cost stays. The
  // basis is read from the row itself, which this transaction holds locked.
  await transaction
    .update(jobs)
    .set({ status: 'queued', attempts: 0, attemptId: null, leaseUntil: null, ...startedOver() })
    .where(eq(jobs.id, row.id));
  return true;
}
