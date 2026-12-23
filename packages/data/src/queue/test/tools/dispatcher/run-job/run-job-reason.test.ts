import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { MAX_ATTEMPTS, runJob } from '../../../../tools/dispatcher/run-job.ts';
import type { JobOutcome } from '../../../../types/kinds.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  openQueueDatabase,
} from '../../../queue-database.ts';
import { faultList, kindOf, recordingHub, runner, runOf } from '../work-bench.ts';

const KIND = 'check';

let database: QueueDatabase;
let db: Database;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
}, TEST_ROWS_TIMEOUT_MS);

test.each<{ case: string; reason: unknown; why: string }>([
  { case: 'blank', reason: ' \n', why: 'it is blank' },
  { case: 'empty', reason: '', why: 'it is blank' },
  { case: 'with a null character', reason: 'a\u0000b', why: 'it holds a null character' },
  { case: 'that is no text', reason: 5, why: 'it is not text' },
])('a reason $case is left out and told, and the job stands with its own class', async (row) => {
  const queue = createQueue(db);
  const { hub, stored } = recordingHub();
  const { faults, onFault } = faultList();
  const id = await queue.enqueue(database.job(KIND, 'scene-1'));
  await db
    .update(jobs)
    .set({ attempts: MAX_ATTEMPTS - 1 })
    .where(eq(jobs.id, id));
  const claimed = await claimOne(queue);
  // The types allow text only: a kind that breaks them must not cost its job the class.
  const reason = row.reason as string;
  const failure: JobOutcome = { kind: 'failed', errorClass: 'model_error', reason };

  await runJob(
    runner(queue, hub, onFault),
    runOf(
      claimed,
      kindOf(KIND, async () => failure),
    ),
  );

  expect(await jobRow(db, id)).toMatchObject({
    status: 'failed',
    errorClass: 'model_error',
    closedReason: null,
  });
  expect(stored.map((event) => event.payload)).toEqual([
    { id, kind: KIND, scope: 'scene-1', code: 'model_error', isFinal: true },
  ]);
  // The whole message: the value itself is not in it.
  const message =
    `job ${id} of kind ${KIND}, scope "scene-1": ` +
    `the reason its work gave for the failure is left out: ${row.why}`;
  expect(faults).toEqual([{ where: 'job', message, cause: expect.any(TypeError), jobId: id }]);
});
