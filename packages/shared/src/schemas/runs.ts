import { z } from 'zod';

export const runState = z.enum(['running', 'paused', 'stopping', 'ended']);

/** The most groups of reasons a run's report keeps. */
export const RUN_REPORT_REASONS_LIMIT = 50;

const count = z.number().int().nonnegative();

/** How many of a run's jobs failed for good, or went stale, with one error class and one reason. */
export const runReportReason = z.object({
  of: z.enum(['failed', 'stale']),
  errorClass: z.string().nullable(),
  reason: z.string().nullable(),
  count,
});

/**
 * A run's jobs, counted. An ended run's report is counted once, at its end, and stored with the
 * run; a live run's is counted anew at each reading. Its jobs add up:
 * `jobs = done + failed + stale + split + cancelled + waiting + running`. The reasons break down
 * the failed and stale jobs and are not part of the sum; with the jobs they leave out,
 * `failed + stale` = the sum of the reasons' counts + `unlisted`.
 * A stored report is read by this schema for as long as its run is the workspace's newest: a field
 * added later needs a default, or every report stored before it stops being readable.
 */
export const runReport = z.object({
  /** The run's jobs: those it took and the halves its splits made. */
  jobs: count,
  done: count,
  failed: count,
  stale: count,
  split: count,
  cancelled: count,
  /** The run's jobs back in the queue. */
  waiting: count,
  /** The run's jobs held by an attempt when the report was counted. */
  running: count,
  /**
   * The jobs queued or running in the workspace when the report was counted, whatever their run.
   */
  left: count,
  /**
   * The failed and stale jobs whose reason is not among those listed: there were more groups than
   * the limit.
   */
  unlisted: count,
  reasons: z.array(runReportReason).max(RUN_REPORT_REASONS_LIMIT),
});
