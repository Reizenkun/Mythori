import type { EventHub } from '../../events/index.ts';
import type { JobKind } from './kinds.ts';
import type { Claimed, Queue } from './queue.ts';

/**
 * Something that went wrong beside the jobs' own ends, for the program's journal: where it
 * happened, what happened, the error behind it, and the job it touched.
 */
export interface Fault {
  where: 'lead' | 'pass' | 'job' | 'event' | 'stop';
  message: string;
  cause?: unknown;
  jobId?: number;
}

/**
 * Takes a fault for the program's journal. Never throws: whoever makes the sink catches what its
 * own writing throws. A caller drops a throw and goes on, so that fault is lost.
 */
export type FaultSink = (fault: Fault) => void;

/**
 * What runs the jobs: the queue they are recorded in, the hub they are announced on, the lease,
 * and the limit on a work after its abort.
 */
export interface JobRunner {
  queue: Queue;
  hub: EventHub;
  leaseMs: number;
  /**
   * How long a job's work may go on after its signal was aborted before the job is given up: a
   * whole number of milliseconds from 0 to 2,147,483,647, which the loop checks when it is made.
   */
  abortLimitMs: number;
  onFault: FaultSink;
}

/** One claimed job to run, with its kind and the run's own signal and pause. */
export interface JobRun {
  claimed: Claimed;
  kind: JobKind;
  signal: AbortSignal;
  shouldHandBack(): boolean;
}
