import type { RunState } from '@mythori/shared/types/runs.ts';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { runs, workspaces } from '../../database/index.ts';
import type { EndedRun, NewRun, Run, RunChange, RunStore } from '../types/runs.ts';
import { reportOf } from './report.ts';

/** The states a run ends from: a paused run waits for the user. */
const ENDING_STATES: readonly RunState[] = ['running', 'stopping'];

/**
 * How long a start or a change of a run waits for a row before it gives up with PostgreSQL's error
 * 55P03. Without a limit, a transaction that holds the row and never ends would hold every start,
 * pause and stop of the workspace for ever, with nothing on the screen.
 */
export const RUN_LOCK_WAIT_LIMIT_MS = 5000;

/** Limits each wait for a lock in the rest of the transaction; the setting ends with it. */
async function limitLockWait(transaction: Transaction): Promise<void> {
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local lock_timeout = ${RUN_LOCK_WAIT_LIMIT_MS}`));
}

/**
 * The workspace's live run: the one already there, unchanged, or a new running one. Throws when
 * the workspace is not there.
 */
export function startRun(store: RunStore, run: NewRun): Promise<RunChange> {
  // Copied before any wait: a caller that changes its run meanwhile would otherwise have one
  // workspace locked and looked in, and the run made in another.
  const { workspaceId, startedBy } = run;
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    // The workspace's row stays locked to the end, so two starts at once make one run. The lock
    // leaves the key alone: the rows that name the workspace, its jobs among them, are still
    // written meanwhile.
    const [workspace] = await transaction
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('no key update');
    if (workspace === undefined) {
      throw new Error(`there is no workspace ${workspaceId}`);
    }
    const live = await liveRunOf(transaction, workspaceId);
    if (live !== null) {
      return { run: live, isChanged: false };
    }
    const [started] = await transaction
      .insert(runs)
      .values({ workspaceId, state: 'running', startedBy, startedAt: new Date(store.now()) })
      .returning();
    if (started === undefined) {
      throw new Error('the run was not inserted');
    }
    return { run: started, isChanged: true };
  });
}

/**
 * Moves the workspace's live run to `to` when it stands at one of `from`: the live run as it
 * stands after, with whether this call changed it. Null when the workspace has none.
 */
export function changeRun(
  store: RunStore,
  workspaceId: string,
  change: { from: readonly RunState[]; to: RunState },
): Promise<RunChange | null> {
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    // Decided on the state as it is at the write: another call, or the end of the run, may have
    // changed it since anyone read it.
    const [changed] = await transaction
      .update(runs)
      .set({ state: change.to })
      .where(and(eq(runs.workspaceId, workspaceId), inArray(runs.state, change.from)))
      .returning();
    if (changed !== undefined) {
      return { run: changed, isChanged: true };
    }
    const live = await liveRunOf(transaction, workspaceId);
    return live === null ? null : { run: live, isChanged: false };
  });
}

/**
 * Ends a running or stopping run with its report, counted in the same transaction. Null when the
 * run is paused, ended or gone: nothing is written.
 */
export function endRun(store: RunStore, runId: number): Promise<EndedRun | null> {
  return store.db.transaction(async (transaction) => {
    await limitLockWait(transaction);
    // The row stays locked to the end: a pause or a stop that comes meanwhile waits, and then
    // finds the run ended.
    const [run] = await transaction.select().from(runs).where(eq(runs.id, runId)).for('update');
    if (run === undefined || !ENDING_STATES.includes(run.state)) {
      return null;
    }
    const report = await reportOf(transaction, run);
    const [ended] = await transaction
      .update(runs)
      .set({ state: 'ended', endedAt: new Date(store.now()), report })
      .where(eq(runs.id, run.id))
      .returning();
    if (ended === undefined) {
      throw new Error('the run locked for its end was not updated');
    }
    return { run: ended, report };
  });
}

/** Every run not ended, the oldest first. */
export async function liveRuns(db: Database): Promise<Run[]> {
  return await db.select().from(runs).where(ne(runs.state, 'ended')).orderBy(asc(runs.id));
}

/** The workspace's run that has not ended; null when it has none. */
export async function liveRunOf(
  querier: Database | Transaction,
  workspaceId: string,
): Promise<Run | null> {
  const [live] = await querier
    .select()
    .from(runs)
    .where(and(eq(runs.workspaceId, workspaceId), ne(runs.state, 'ended')));
  return live ?? null;
}
