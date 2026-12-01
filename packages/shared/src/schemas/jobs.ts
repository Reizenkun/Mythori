import { z } from 'zod';

export const jobStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled', 'superseded']);

/** The statuses of a job that is still to run or running: one scope holds at most one such job. */
export const activeJobStatus = jobStatus.extract(['queued', 'running']);

export const attemptStatus = z.enum(['running', 'ok', 'error', 'discarded']);
