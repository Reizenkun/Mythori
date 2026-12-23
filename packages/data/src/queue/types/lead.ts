import type { PoolClient } from 'pg';

/** A job the return gave back to the queue. */
export interface ReturnedJob {
  id: number;
  workspaceId: string;
  kind: string;
  scope: string;
}

/**
 * The return of the jobs left running, on the lead's own connection: the jobs it returned, lowest
 * id first.
 */
export type Returning = (
  client: PoolClient,
  exceptIds: readonly number[],
) => Promise<ReturnedJob[]>;

/** The lead of the queue, held by one program at a time through a session of its own. */
export interface LeadLock {
  /**
   * False once the session that held the lock has ended, after release(), and after a return that
   * did not end within its limit.
   */
  isHeld(): boolean;
  /**
   * Returns every job that is running when it reads them, but those left out by id, to the queue,
   * and ends their running attempts as discarded: the jobs it returned, lowest id first. It does
   * not tell whose attempt a job has, nor whether its lease has run out: the caller, which has just
   * taken the lead, calls it before it claims and names the jobs it still has a work for. An
   * attempt that still runs loses its job. Its later word changes neither the job's status nor its
   * result nor its checkpoint: it ends the attempt's record as discarded, with the error class it
   * names, and what the attempt spent is recorded there and added to the job's cost once. Each job
   * returned gets back the attempt its last claim counted; one asked to run again starts over at
   * none.
   * It runs in the lead's own session, so it is done before the lead is free, or not at all. At the
   * server it waits for a job's row no longer than LOCK_WAIT_LIMIT_MS, and each of its statements,
   * and each idle wait between them, has RETURN_STATEMENT_LIMIT_MS.
   * Rejects, with nothing begun, when the lead is not held or a return is already under way.
   * Rejects when it is not done within RETURN_LIMIT_MS, when the lead is given up meanwhile, and
   * when the session ends meanwhile: after each of these the lead is no longer held.
   */
  returnAbandoned(exceptIds?: readonly number[]): Promise<ReturnedJob[]>;
  /**
   * Gives the lead up, and its connection back to the pool. Call it before the database is
   * closed: the close waits for every connection taken. A lead that was lost has already given
   * its connection back. A second call returns the first call's promise. While a return is under
   * way it ends the session without unlocking first.
   */
  release(): Promise<void>;
}
