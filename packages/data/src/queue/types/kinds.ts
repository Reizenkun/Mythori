import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type {
  AttemptUsage,
  CheckpointWrite,
  Claimed,
  HalfScopes,
  Job,
  JobCheckpoint,
  JobWrite,
} from './queue.ts';

/** What the work of a kind gets for one attempt at one job. */
export interface JobContext {
  claimed: Claimed;
  /**
   * Aborted when the run is stopped, the program stops leading, or the attempt lost the job. A
   * work that was aborted returns `handBack` or `failed` with what it spent: both are recorded as
   * a hand-back that keeps it. A work that throws loses what it spent. A work that does not end
   * within the runner's limit after the abort is given up, and what it says later is dropped.
   */
  signal: AbortSignal;
  /** True once the run is paused or stopping: a long job stops between two calls and hands itself back. */
  shouldHandBack(): boolean;
  /**
   * queue.checkpoint for this attempt: the place the write returns is stored; `where` is stored
   * when it returns none. False when the attempt no longer owns the job, and once the work has
   * ended or was given up.
   */
  checkpoint(where: JobCheckpoint, write: CheckpointWrite): Promise<boolean>;
}

/** How the work of one attempt ended, with what it spent. */
export type JobOutcome =
  | { kind: 'done'; write: JobWrite; usage?: AttemptUsage }
  | { kind: 'handBack'; usage?: AttemptUsage }
  | {
      kind: 'failed';
      errorClass: string;
      /**
       * Why, in words: written on the job when this failure gives it up. A failure that divides
       * the job (the class of an answer cut short) ends by the division, whose reasons are its
       * own: these words are not read. Text with something in it and no null character.
       */
      reason?: string;
      usage?: AttemptUsage;
    };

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
