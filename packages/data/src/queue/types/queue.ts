import type { Database, jobs, Transaction } from '../../database/index.ts';
import type { LeadLock } from './lead.ts';

/** A job's row as the queue reads it. */
export type Job = typeof jobs.$inferSelect;

export type JobStatus = Job['status'];

/** What a job was made from, by name: a later check compares it with what is there now. */
export type JobBasis = Record<string, string>;

/** Where a long job stands, written by its attempt so that a later one goes on from there. */
export type JobCheckpoint = Record<string, string | number>;

/** The time in milliseconds: Date.now, or a clock a test moves. */
export type Clock = () => number;

/** What an attempt spent, as it reports it at its end. A field left out is recorded as unknown. */
export interface AttemptUsage {
  serviceId?: string;
  modelId?: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  calls?: number;
  unreadable?: number;
  repaired?: number;
}

/** The caller's write, made in the operation's own transaction. It must not write the job's own row. */
export type JobWrite = (transaction: Transaction) => Promise<void>;

/**
 * The caller's write that goes in with a checkpoint, under the same rule. It may give the place
 * the job stands at, when that is known only once the write is made.
 */
export type CheckpointWrite = (transaction: Transaction) => Promise<void> | Promise<JobCheckpoint>;

/**
 * What a failed attempt asks of its job: whether it may be tried again, the caller's write for
 * when it is given up, what the attempt spent, and why the job stands.
 */
export interface FailOptions {
  retry: boolean;
  onGiveUp?: JobWrite;
  usage?: AttemptUsage;
  /**
   * Why the job stands, written when it is given up. There, a blank reason or one holding a null
   * character is refused with a TypeError and nothing is written; a job not given up never reads
   * it.
   */
  reason?: string;
  /**
   * The failure is written in place of a hand-back, whose work did not run to its end: a job that
   * waits again keeps its count of worker deaths. A job closed as failed keeps it anyway.
   */
  keepsWorkerDeaths?: boolean;
}

/**
 * How a failure ended: the job stands as failed; it waits for another attempt, or starts over
 * because it was asked to run again; or the attempt no longer owned it.
 */
export type FailEnd = 'failed' | 'queued' | 'lost';

/** How an attempt ends: when, with which error, and what it spent. */
export interface AttemptEnd {
  at: Date;
  errorClass?: string;
  usage?: AttemptUsage;
}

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

/** What names a job: the workspace, the project, the kind and the scope. */
export type JobKey = Pick<NewJob, 'workspaceId' | 'projectId' | 'kind' | 'scope'>;

/** The job that stands for a key, as a screen tells of it. */
export interface StandingJob {
  id: number;
  status: JobStatus;
  errorClass: string | null;
  closedReason: string | null;
  checkpoint: JobCheckpoint | null;
}

/** What became of a job asked for again unless it is active: queued, or active and left as it was. */
export type RequeueEnd = { kind: 'queued'; id: number } | { kind: 'active'; id: number };

/** The scopes of the two halves a job is divided into. */
export type HalfScopes = readonly [string, string];

/** Where a job a split adds comes from: the job divided, and the run that job belongs to. */
export interface JobOrigin {
  parentId: number;
  runId: number | null;
}

/** Which jobs a claim may take: every field given narrows them; an empty list of kinds does not. */
export interface JobFilter {
  workspaceId?: string;
  projectId?: string;
  kinds?: readonly string[];
  /** Jobs left out by id; an empty list leaves none out. */
  exceptIds?: readonly number[];
  /** Only jobs whose worker died at least this many times in a row. */
  minWorkerDeaths?: number;
  /** Only jobs whose worker died fewer than this many times in a row. */
  belowWorkerDeaths?: number;
}

/** Who takes a job: the worker of the attempt, and the run the job is taken for, when there is one. */
export interface Taker {
  worker: string;
  runId?: number;
}

/**
 * A job taken by one attempt. The attempt owns the job while the job's attemptId is this one and
 * it is running.
 */
export interface Claimed {
  job: Job;
  attemptId: string;
}

/** Where a query runs: the database itself, or a transaction on it. */
export type Querier = Database | Transaction;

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
   * Like enqueue, but a job of the key that is not running is queued again from its start, with
   * the basis given; a running one is marked to run again, and the basis given is kept for that
   * run. Returns the job's id.
   */
  requeue(job: NewJob): Promise<number>;
  /**
   * Like requeue, but a job of the key that waits or runs is left as it is, with its basis and its
   * checkpoint and no request to run again: 'active' with its id. 'queued' with the id of the job
   * that was queued again from its start, or added.
   */
  requeueUnlessActive(job: NewJob): Promise<RequeueEnd>;
  /** The job that stands for the key: any but a superseded one. Null when there is none. */
  standing(key: JobKey): Promise<StandingJob | null>;
  /**
   * Takes the next job the filter names for a new attempt of the worker: a queued one, or a
   * running one whose lease has run out. Null when there is none. With a run given, the job taken
   * belongs to that run from then on; with none, it keeps the run it had. A run that is not
   * running takes nothing: null. A dead worker's job that was asked to run again starts over from
   * the basis that request gave.
   */
  claim(
    worker: string,
    filter: JobFilter,
    leaseMs: number,
    runId?: number,
  ): Promise<Claimed | null>;
  /** Moves the lease on; false when the attempt no longer owns the job. */
  heartbeat(claimed: Claimed, leaseMs: number): Promise<boolean>;
  /**
   * Records where the job stands, with the caller's write in the same transaction, while the
   * attempt owns it; the lease is left as it is. The place the write returns is stored; `where`
   * is stored when it returns none. False when the attempt no longer owns the job: the write is
   * not made.
   */
  checkpoint(claimed: Claimed, where: JobCheckpoint, write: CheckpointWrite): Promise<boolean>;
  /**
   * Puts the job back to wait for the next claim, with its basis and where it stands, while the
   * attempt owns it; a job asked to run again while it ran starts over instead. False when the
   * attempt no longer owns the job: only what the attempt spent is kept.
   */
  handBack(claimed: Claimed, usage?: AttemptUsage): Promise<boolean>;
  /**
   * Ends the job as done, with the caller's write in the same transaction, while the attempt owns
   * it; a job asked to run again while it ran is queued again. 'lost' when the attempt no longer
   * owns the job: the write is not made, and only what the attempt spent is kept. 'stale' when
   * the write threw StaleBasisError: nothing the write wrote stays, the job is closed as
   * superseded with the error's reason, and what the attempt spent is kept.
   */
  complete(
    claimed: Claimed,
    write: JobWrite,
    usage?: AttemptUsage,
  ): Promise<'done' | 'lost' | 'stale'>;
  /**
   * Closes the job as superseded and queues its two halves, while the attempt owns it: the
   * halves' ids, in the order of the scopes. A half whose key already has a standing job acts on
   * that job as a requeue does. Null when the attempt no longer owns the job: only what the
   * attempt spent is kept.
   */
  split(
    claimed: Claimed,
    scopes: HalfScopes,
    usage?: AttemptUsage,
  ): Promise<[number, number] | null>;
  /**
   * Ends the attempt with the error, while it owns the job: the job waits for another attempt
   * when the options allow a retry, and is closed as failed otherwise, with their give-up write
   * in the same transaction. A job asked to run again while it ran starts over instead, and the
   * give-up write is not made. 'failed' when the job stands as failed, 'queued' when it waits or
   * starts over. 'lost' when the attempt no longer owns the job: only what the attempt spent, and
   * its error, are kept.
   */
  fail(claimed: Claimed, errorClass: string, options: FailOptions): Promise<FailEnd>;
  /**
   * Cancels a queued or running job: a running attempt loses it at once, and a request to run it
   * again is dropped.
   */
  cancel(jobId: number): Promise<void>;
  /** How many of the jobs the filter names stand at each status; a status with none counts 0. */
  counts(filter: JobFilter): Promise<Record<JobStatus, number>>;
  /** Whether any job the filter names waits or runs. */
  anyActive(filter: JobFilter): Promise<boolean>;
  /**
   * Whether a claim of the filter would find a job now: one waiting, or running with a lease that
   * ran out, whose row no other write holds. It locks the row it finds as the claim's pick does,
   * for its own statement only.
   */
  anyClaimable(filter: JobFilter): Promise<boolean>;
  /**
   * Takes the lead of the queue for this program, or null when another session holds it.
   * onLost is called once, with the reason, when the lead's session ends before release and
   * before a return past its limit ends it.
   */
  takeLead(onLost: (reason: string) => void): Promise<LeadLock | null>;
}
