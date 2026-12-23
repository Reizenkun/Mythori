import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import type { EventHub, NewEvent } from '../../../../../events/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import {
  ABORT_LIMIT_MS,
  MAX_ATTEMPTS,
  NOWHERE_TO_SPLIT,
  runJob,
} from '../../../../tools/dispatcher/run-job.ts';
import type { Fault, FaultSink, JobRunner } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { AttemptUsage, Claimed, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  LEASE_MS,
  openQueueDatabase,
} from '../../../queue-database.ts';
import { faultList, kindOf, recordingHub, runOf } from '../work-bench.ts';

const KIND = 'check';
const SCOPE = 'scene-1';
const TRUNCATED = 'truncated';
const USAGE: AttemptUsage = { modelId: 'model-a', outputTokens: 450, costUsd: 0.125 };
// A row makes about ten trips to the database, and on a loaded machine one trip can wait seconds
// for a connection. No row here measures speed or has a slower way to the same end.
const ROW_TIMEOUT_MS = 60_000;

let database: QueueDatabase;
let db: Database;
let queue: Queue;
let hub: EventHub;
let stored: NewEvent[];
let faults: Fault[];
let onFault: FaultSink;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  queue = createQueue(db);
  ({ hub, stored } = recordingHub());
  ({ faults, onFault } = faultList());
}, TEST_ROWS_TIMEOUT_MS);

/** A job of the kind claimed at the attempt given. */
async function claimedAt(attempt: number): Promise<Claimed> {
  const id = await queue.enqueue(database.job(KIND, SCOPE));
  await db
    .update(jobs)
    .set({ attempts: attempt - 1 })
    .where(eq(jobs.id, id));
  return await claimOne(queue);
}

/** The runner on the queue given. */
function runner(on: Queue): JobRunner {
  return { queue: on, hub, leaseMs: LEASE_MS, abortLimitMs: ABORT_LIMIT_MS, onFault };
}

test.each<{ case: string; attempt: number; more: Pick<JobKind, 'split'> }>([
  { case: 'no split', attempt: 1, more: {} },
  { case: 'a split that gives null', attempt: 1, more: { split: () => null } },
  // The attempts rule alone would not queue this one: its class and its reason are what is read.
  { case: 'a split that gives null', attempt: MAX_ATTEMPTS, more: { split: () => null } },
])(
  'a cut-off answer with $case, whose failure throws once at attempt $attempt, stands as cut off with nowhere to split',
  { timeout: ROW_TIMEOUT_MS },
  async ({ attempt, more }) => {
    const claimed = await claimedAt(attempt);
    const { id } = claimed.job;
    expect(claimed.job.attempts).toBe(attempt);
    const refusal = new Error('the database refused the failure');
    let failures = 0;
    const failsOnce: Queue = {
      ...queue,
      fail: (...args) => {
        failures += 1;
        return failures === 1 ? Promise.reject(refusal) : queue.fail(...args);
      },
    };
    let works = 0;
    const kind = kindOf(
      KIND,
      async () => {
        works += 1;
        return { kind: 'failed', errorClass: TRUNCATED, usage: USAGE };
      },
      more,
    );

    await runJob(runner(failsOnce), runOf(claimed, kind));

    expect(await jobRow(db, id)).toMatchObject({
      status: 'failed',
      errorClass: TRUNCATED,
      closedReason: NOWHERE_TO_SPLIT,
      attempts: attempt,
      costUsd: 0.125,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
      status: 'error',
      errorClass: TRUNCATED,
      ...USAGE,
    });
    const message = expect.stringContaining('its end could not be recorded');
    expect(faults).toEqual([{ where: 'job', message, cause: refusal, jobId: id }]);
    // The very error, not one that reads the same.
    expect(faults[0]?.cause).toBe(refusal);
    const { workspaceId } = database;
    const payload = { id, kind: KIND, scope: SCOPE, code: TRUNCATED, isFinal: true };
    expect(stored).toEqual([{ workspaceId, channel: WORK_CHANNEL, type: 'job.failed', payload }]);
    expect(works).toBe(1);
    expect(failures).toBe(2);
  },
);
