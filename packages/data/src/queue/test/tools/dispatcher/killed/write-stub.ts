import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../../../../database/index.ts';
import { aborted } from '../../../../tools/dispatcher/waits.ts';
import { StaleBasisError } from '../../../../tools/stale-basis.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Job, JobBasis } from '../../../../types/queue.ts';

// The worker of the kill test loads this file: it imports no vitest.

/** The kind of the stand-in for a model's job. */
export const STUB_KIND = 'check';

/** Why a job whose scope's version changed while it waited is closed. */
export const STALE_REASON = 'the basis changed while the job waited';

/**
 * The table the stand-in writes to: each scope's version, and how many writes it took. It lives
 * in the test's own cluster and goes away with it.
 */
export async function createWriteStub(db: Database): Promise<void> {
  await db.execute(
    sql`create table if not exists write_stub (scope text primary key, version text not null, writes integer not null default 0)`,
  );
}

/**
 * Counts one write for the scope, in the job's own transaction, while the scope still has the
 * version the job was made from; throws StaleBasisError when it has another.
 */
async function writeOnce(
  transaction: Transaction,
  made: { scope: string; version: string | null },
): Promise<void> {
  const { scope, version } = made;
  const result = await transaction.execute(
    sql`update write_stub set writes = writes + 1 where scope = ${scope} and version = ${version}`,
  );
  if ((result.rowCount ?? 0) === 0) {
    throw new StaleBasisError(STALE_REASON);
  }
}

/**
 * The stand-in for a model's job, of the junior role: it waits the time given for its job, as a
 * model's call would, and is done with one write. Aborted, it throws the signal's reason.
 */
export function stubKind(waitMs: (job: Job) => number): JobKind {
  return {
    name: STUB_KIND,
    role: 'junior',
    work: async ({ claimed, signal }) => {
      const { job } = claimed;
      // Read before the wait: the write counts against the job as it was claimed.
      const basis = job.basis as JobBasis | null;
      const made = { scope: job.scope, version: basis?.version ?? null };
      await Promise.race([delay(waitMs(job)), aborted(signal)]);
      signal.throwIfAborted();
      return {
        kind: 'done',
        usage: { inputTokens: 10, outputTokens: 10, calls: 1 },
        write: (transaction) => writeOnce(transaction, made),
      };
    },
  };
}
