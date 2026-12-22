import { z } from 'zod';
import { eventKinds, jobIdentity } from '../schemas/events.ts';
import { runReport, runState } from '../schemas/runs.ts';

/** The run's snapshot; a control call goes to `<path>/<action>`. */
export const RUN_PATH = '/api/run';

/** A pause, a resume or a stop while the workspace has no live run. */
export const RUN_NONE = 'run.none';

export const runAction = z.enum(['start', 'pause', 'resume', 'stop']);

/** The answer to a control call: the payload of `run.state`, the same schema. */
export const runStateAnswer = eventKinds['run.state'].payload;

/** The most jobs at work a snapshot lists. */
export const JOBS_AT_WORK_LIMIT = 100;

/**
 * The run as the database holds it: the workspace's newest run, its counts and the jobs at work.
 * The page reads it again at each event of the work channel and at the first frame of each
 * connection of the stream, and takes every number from one snapshot: nothing is counted from the
 * events. An event only says "read again": events can come in any order, and one can come with
 * nothing changed.
 * An event comes when a run starts, changes its state or ends, and when a job starts, ends, fails
 * or is split. These changes of jobs send none: a job enqueued, requeued or cancelled; a claimed
 * job handed back before its run began; the jobs a dead worker left running, returned to the queue.
 * A change of the run whose event could not be stored sends none either, so a page also reads the
 * snapshot again after a control call that failed.
 */
export const runSnapshot = z.object({
  /**
   * The newest stored event when the reading began, 0 when none was ever stored. What the stored
   * events up to it tell of the run's state, of a live run's counts and of the jobs at work is in
   * the snapshot; what a later one tells may be too. An ended run's counts are those of its end.
   * The snapshot holds no hold of a model role and no single job's failure: an event up to this id
   * that tells of one is not sent again to a page that follows from here.
   */
  lastEventId: z.number().int().nonnegative(),
  /** The workspace's newest run, live or ended; null when it never had one. */
  run: z
    .object({
      id: z.number().int().positive(),
      state: runState,
      /** In ms, like `endedAt`. */
      startedAt: z.number(),
      endedAt: z.number().nullable(),
      /** A live run: its jobs counted as they stand. An ended run: its stored report. */
      report: runReport,
    })
    .nullable(),
  /**
   * The workspace's jobs at work, lowest id first, at most JOBS_AT_WORK_LIMIT; a live run's
   * `report.running` counts all of its own.
   */
  jobsAtWork: z.array(jobIdentity).max(JOBS_AT_WORK_LIMIT),
});
