import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { AttemptUsage, Claimed, HalfScopes, Job, JobCheckpoint, JobWrite } from './queue.ts';

/** What the work of a kind gets for one attempt at one job. */
export interface JobContext {
  claimed: Claimed;
  /** Aborted when the run is stopped, the program stops leading, or the attempt lost the job. */
  signal: AbortSignal;
  /** True once the run is paused or stopping: a long job stops between two calls and hands itself back. */
  shouldHandBack(): boolean;
  /** queue.checkpoint for this attempt: false when it no longer owns the job. */
  checkpoint(where: JobCheckpoint, write: JobWrite): Promise<boolean>;
}

/** How the work of one attempt ended, with what it spent. */
export type JobOutcome =
  | { kind: 'done'; write: JobWrite; usage?: AttemptUsage }
  | { kind: 'handBack'; usage?: AttemptUsage }
  | { kind: 'failed'; errorClass: string; usage?: AttemptUsage };

/** One kind of job: the jobs of the queue whose kind is its name are worked by it. */
export interface JobKind {
  name: string;
  /** The model field the kind calls; none for a kind that calls no model. */
  role?: ModelField;
  work(context: JobContext): Promise<JobOutcome>;
  /** The scopes of the job's two halves, or null when there is nowhere to split. */
  split?(job: Job): HalfScopes | null;
}

/** The kinds the program works, by name. */
export interface KindRegistry {
  kind(name: string): JobKind | undefined;
  names(): readonly string[];
}
