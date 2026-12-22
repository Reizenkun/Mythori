import { sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { modelCalls } from '../../database/index.ts';
import type { CallRecord } from '../types/model-calls.ts';

/**
 * How long a call's row waits for its attempt's row, which another transaction holds, before it
 * gives up with PostgreSQL's error 55P03. Without a limit, a transaction that holds the row and
 * never ends would hold the job that made the call for ever, with nothing on the screen.
 */
export const CALL_LOG_LOCK_WAIT_LIMIT_MS = 5_000;

/** Writes the call's row. Throws what the database refuses: its code is on the error's cause. */
export async function insertCall(db: Database, record: CallRecord): Promise<void> {
  // Copied before any wait: a caller that changes its record meanwhile changes no row.
  const row = { ...record };
  await db.transaction(async (transaction) => {
    // The command refuses a bound parameter: its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${CALL_LOG_LOCK_WAIT_LIMIT_MS}`));
    await transaction.insert(modelCalls).values(row);
  });
}
