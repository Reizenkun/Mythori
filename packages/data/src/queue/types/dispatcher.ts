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

/** What runs the jobs: the queue they are recorded in, the hub they are announced on, the lease. */
export interface JobRunner {
  queue: Queue;
  hub: EventHub;
  leaseMs: number;
  onFault: FaultSink;
}

/** One claimed job to run, with its kind and the run's own signal and pause. */
export interface JobRun {
  claimed: Claimed;
  kind: JobKind;
  signal: AbortSignal;
  shouldHandBack(): boolean;
}
