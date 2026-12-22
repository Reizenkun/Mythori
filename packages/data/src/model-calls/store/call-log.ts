import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, eq, gt, inArray, lt, max, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Database, Transaction } from '../../database/index.ts';
import { jobAttempts, jobs, modelCalls } from '../../database/index.ts';
import { OUTCOME_OK } from '../tools/call-row.ts';
import { ANSWER_CLASSES, SERVICE_CLASSES } from '../tools/hold-rule.ts';
import type { CallRecord } from '../types/model-calls.ts';

/**
 * How long a call's row waits for its attempt's row, which another transaction holds, before it
 * gives up with PostgreSQL's error 55P03. Without a limit, a transaction that holds the row and
 * never ends would hold the job that made the call for ever, with nothing on the screen.
 */
export const CALL_LOG_LOCK_WAIT_LIMIT_MS = 5_000;

/**
 * How long one reading of a failure's proof may take before the database ends it with PostgreSQL's
 * error 57014: the log has no index by field, and the job waits for the answer.
 */
export const PROOF_READ_LIMIT_MS = 5_000;

/** The call a proof is asked for: its job, what it called, and its own row in the log. */
interface AskedCall {
  workspaceId: string;
  jobId: number;
  field: ModelField;
  generation: number;
  callId: number;
}

/**
 * Writes the call's row and gives its id. Throws what the database refuses: its code is on the
 * error's cause.
 */
export async function insertCall(db: Database, record: CallRecord): Promise<number> {
  // Copied before any wait: a caller that changes its record meanwhile changes no row.
  const row = { ...record };
  return await db.transaction(async (transaction) => {
    // The command refuses a bound parameter: its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${CALL_LOG_LOCK_WAIT_LIMIT_MS}`));
    const [written] = await transaction
      .insert(modelCalls)
      .values(row)
      .returning({ id: modelCalls.id });
    if (written === undefined) {
      throw new Error('the row of the call was not written');
    }
    return written.id;
  });
}

/**
 * Whether the log holds an answer the role's service gave another job of the workspace, under the
 * same settings, between the job's newest earlier failure with a service class and the call of the
 * given row. Throws what the database refuses, the end of its limit too (57014), its code on the
 * error's cause.
 */
export async function answeredBetween(db: Database, asked: AskedCall): Promise<boolean> {
  // Copied before any wait: a caller that changes what it asked meanwhile changes no answer.
  const call = { ...asked };
  return await db.transaction(async (transaction) => {
    // Built from the constant alone, as above.
    await transaction.execute(sql.raw(`set local statement_timeout = ${PROOF_READ_LIMIT_MS}`));
    const answers = await transaction
      .select({ id: modelCalls.id })
      .from(modelCalls)
      .innerJoin(jobAttempts, eq(jobAttempts.attemptId, modelCalls.attemptId))
      .innerJoin(jobs, eq(jobs.id, jobAttempts.jobId))
      .where(
        and(
          gt(modelCalls.id, sql`(${newestFailureBefore(transaction, call)})`),
          lt(modelCalls.id, call.callId),
          eq(modelCalls.field, call.field),
          eq(modelCalls.generation, call.generation),
          inArray(modelCalls.outcome, [OUTCOME_OK, ...ANSWER_CLASSES]),
          ne(jobAttempts.jobId, call.jobId),
          eq(jobs.workspaceId, call.workspaceId),
        ),
      )
      .limit(1);
    return answers.length === 1;
  });
}

/**
 * The id of the job's newest failure with a service class before the call, of the same field and
 * settings; null when it has none, and then no row is past it.
 */
function newestFailureBefore(transaction: Transaction, call: AskedCall) {
  const failures = alias(modelCalls, 'failures');
  const attempts = alias(jobAttempts, 'attempts_of_failures');
  return transaction
    .select({ id: max(failures.id) })
    .from(failures)
    .innerJoin(attempts, eq(attempts.attemptId, failures.attemptId))
    .where(
      and(
        eq(attempts.jobId, call.jobId),
        eq(failures.field, call.field),
        eq(failures.generation, call.generation),
        inArray(failures.outcome, [...SERVICE_CLASSES]),
        lt(failures.id, call.callId),
      ),
    );
}
