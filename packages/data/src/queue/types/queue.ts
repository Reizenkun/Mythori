import type { Database, jobs } from '../../database/index.ts';

/** A job's row as the queue reads it. */
export type Job = typeof jobs.$inferSelect;

export type JobStatus = Job['status'];

/** What a job was made from, by name: a later check compares it with what is there now. */
export type JobBasis = Record<string, string>;

/** The time in milliseconds: Date.now, or a clock a test moves. */
export type Clock = () => number;

/**
 * A job to add. Its key is the workspace, the project, the kind and the scope; a job with no
 * project has a key of its own, as the unique index counts it.
 */
export interface NewJob {
  workspaceId: string;
  projectId?: string | null;
  kind: string;
  scope: string;
  priority?: number;
  basis?: JobBasis;
}

/** What every store function of the queue works with. */
export interface QueueStore {
  db: Database;
  now: Clock;
}

export interface Queue {
  /**
   * Adds a queued job unless its key already has one that is not superseded, done, failed and
   * cancelled ones included. Returns the job's id.
   */
  enqueue(job: NewJob): Promise<number>;
  /**
   * Like enqueue, but a done, failed or cancelled job of the key is queued again from its start,
   * with the basis given. Returns the job's id.
   */
  requeue(job: NewJob): Promise<number>;
}
