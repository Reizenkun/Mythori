import { and, asc, eq, inArray, notInArray, type SQL, sql } from 'drizzle-orm';
import type { Transaction } from '../../../database/index.ts';
import { jobAttempts, jobs } from '../../../database/index.ts';
import type { ReturnedJob } from '../../types/lead.ts';
import type { QueueStore } from '../../types/queue.ts';
import { limitLockWait, runAgain } from '../ownership.ts';

/**
 * How long one statement of the return may run at the server, and how long its transaction may sit
 * idle.
 */
export const RETURN_STATEMENT_LIMIT_MS = 30_000;

/** Limits the rest of the transaction: each statement, and each idle wait for the next one. */
export async function limitReturn(transaction: Transaction): Promise<void> {
  // The commands refuse a bound parameter: their text is built from the constant alone.
  await transaction.execute(sql.raw(`set local statement_timeout = ${RETURN_STATEMENT_LIMIT_MS}`));
  await transaction.execute(
    sql.raw(`set local idle_in_transaction_session_timeout = ${RETURN_STATEMENT_LIMIT_MS}`),
  );
}

/**
 * Returns every job that is running when it reads them, but those left out by id, to the queue,
 * and ends their running attempts as discarded: the jobs it returned, lowest id first. It does not
 * tell whose attempt a job has, nor whether its lease has run out. Meant for the program that has
 * just taken the lead, before it claims, which leaves out the jobs it still has a work for: every
 * other running job is taken as left behind: by a worker that died, or by a program that lost the
 * lead and still runs it. An attempt that still runs loses its job. Its later word changes neither
 * the job's status nor its result nor its checkpoint: it ends the attempt's record as discarded,
 * with the error class it names, and what the attempt spent is recorded there and added to the
 * job's cost once. A job asked to run again starts over from the basis that request gave, its count
 * of worker deaths at 0; any other gets back the attempt its last claim counted, has one more death
 * of its worker in a row counted, and keeps the attempts counted before, its basis, checkpoint,
 * error and cost.
 * Its transaction waits for a job's row no longer than LOCK_WAIT_LIMIT_MS, and each of its
 * statements, and each idle wait between them, has RETURN_STATEMENT_LIMIT_MS at the server.
 */
export function returnAbandoned(
  store: QueueStore,
  exceptIds?: readonly number[],
): Promise<ReturnedJob[]> {
  // Copied at the call: a caller that changes its list while the return waits does not change it.
  const leftOut = [...(exceptIds ?? [])];
  const conditions: SQL[] = [eq(jobs.status, 'running')];
  if (leftOut.length > 0) {
    conditions.push(notInArray(jobs.id, leftOut));
  }
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    await limitReturn(transaction);
    const running = await transaction
      .select()
      .from(jobs)
      .where(and(...conditions))
      .orderBy(asc(jobs.id))
      .for('update');
    if (running.length === 0) {
      return [];
    }
    // Read once the rows are locked: a return that waited for them ends the attempts when it acts.
    const now = new Date(store.now());
    const runningIds = running.map((row) => row.id);
    await transaction
      .update(jobAttempts)
      .set({ status: 'discarded', endedAt: now })
      .where(and(inArray(jobAttempts.jobId, runningIds), eq(jobAttempts.status, 'running')));
    const keptIds = running.filter((row) => !row.runAgain).map((row) => row.id);
    if (keptIds.length > 0) {
      // The attempt its last claim counted is given back: a job left behind, by a worker that died
      // or by a program that lost the lead and still runs it, has not failed. The failures counted
      // before stay. One more death of its worker in a row is counted instead: a job that kills
      // every worker it runs on is closed by that count.
      await transaction
        .update(jobs)
        .set({
          status: 'queued',
          attempts: sql`greatest(${jobs.attempts} - 1, 0)`,
          workerDeaths: sql`${jobs.workerDeaths} + 1`,
          attemptId: null,
          leaseUntil: null,
        })
        .where(inArray(jobs.id, keptIds));
    }
    for (const row of running) {
      await runAgain(transaction, row);
    }
    return running.map(({ id, workspaceId, kind, scope }) => ({ id, workspaceId, kind, scope }));
  });
}
