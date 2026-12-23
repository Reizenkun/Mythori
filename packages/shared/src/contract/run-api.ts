import { z } from 'zod';
import { eventKinds, jobIdentity } from '../schemas/events.ts';
import { modelField } from '../schemas/model-choices.ts';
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

/** A model role that waits because of its service or its own setup, as the snapshot lists it. */
export const roleHoldView = z.object({
  field: modelField,
  /** Why it waits, in a word of the program. Open: a new reason needs no new contract. */
  reason: z.string(),
  /**
   * The words of the service or of the failure, as they are stored: that they hold no key is the
   * duty of the code that writes the hold. Null when there are none.
   */
  detail: z.string().nullable(),
  /**
   * Since when it waits for this reason, in ms, like `retryAt`. It starts again when the reason
   * changes, and at the role's next call once the hold has been due for longer than the longest
   * pause.
   */
  since: z.number(),
  /**
   * When the role may be tried again. A time ahead does not say why: its pause runs, a call is
   * trying the role, or such a call died with the program or ended without its last write. A call
   * moves the time on while it tries the role, and no event tells of it: the call may still run
   * when the time shown has passed. Null, or past at the reading: the role's next call may try it.
   */
  retryAt: z.number().nullable(),
});

/**
 * The run as the database holds it: the workspace's newest run, its counts, the jobs at work and
 * the model roles that wait.
 * The page reads it again at each event of the work channel and at the first frame of each
 * connection of the stream, and takes every number from one snapshot: nothing is counted from the
 * events. An event only says "read again": events can come in any order, and one can come with
 * nothing changed.
 * An event comes when a run starts, changes its state or ends, when a job starts, leaves work,
 * fails or is split, and when a model role begins to wait, has its hold renewed or stops waiting.
 * These changes send none: a job enqueued, requeued or cancelled; a hold's `retryAt` and `since`,
 * moved by a call that tries the role. A change of the run whose event could not be stored sends
 * none either, so a page also reads the snapshot again after a control call that failed. Nor does
 * a return of the jobs a dead worker left, when its answer was lost after its commit: a page that
 * read those jobs at work shows them so until its next event or connection. A hold placed or lifted
 * whose event could not be stored shows at the page's next reading.
 */
export const runSnapshot = z.object({
  /**
   * The newest stored event when the reading began, 0 when none was ever stored. What the stored
   * events up to it tell of the run's state, of a live run's counts, of the jobs at work and of
   * the model roles that wait is in the snapshot; what a later one tells may be too. An ended
   * run's counts are those of its end. The snapshot holds no single job's failure: an event up to
   * this id that tells of one is not sent again to a page that follows from here.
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
  /**
   * The model roles that wait, by the name of their field, one for a field at most. A role is
   * listed until a call that tries it goes through, its settings are saved or a check of its
   * service passes, whether or not its time to try again has come; a role with no model, until one
   * is chosen for it.
   */
  holds: z.array(roleHoldView).max(modelField.options.length),
});
