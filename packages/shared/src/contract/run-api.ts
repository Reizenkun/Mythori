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
 * The run as the database holds it. An event of the stream says it changed: the page reads it
 * again and does no arithmetic on its counts. Two events of one run can come out of order.
 */
export const runSnapshot = z.object({
  /**
   * The newest stored event when the reading began, 0 when none was ever stored. Every stored
   * event up to it is in the snapshot; a later one may be too.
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
