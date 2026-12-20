import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import type { EventHub, HubEvent, NewEvent } from '../../../../events/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { createQueue } from '../../../store/queue.ts';
import { MAX_WORKER_DEATHS, runJob } from '../../../tools/dispatcher/run-job.ts';
import type { Fault } from '../../../types/dispatcher.ts';
import type { JobKind } from '../../../types/kinds.ts';
import type { Claimed, Queue } from '../../../types/queue.ts';
import type { QueueDatabase } from '../../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  jobRow,
  openQueueDatabase,
  returnedByLead,
} from '../../queue-database.ts';
import {
  callsOf,
  faultList,
  kindOf,
  recordingHub,
  runner,
  runOf,
  standInClaimed,
  standInQueue,
} from './work-bench.ts';

const WORKER_DIED = 'worker_died';

let database: QueueDatabase;
let db: Database;
let hub: EventHub;
let stored: NewEvent[];
let heard: HubEvent[];
let faults: Fault[];
let onFault: (fault: Fault) => void;

// Opened for the rows of the last block; the stand-in rows before it do not touch it.
beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(() => {
  ({ hub, stored, heard } = recordingHub());
  ({ faults, onFault } = faultList());
});

/** A claim on the stand-in job, at its first attempt, with the deaths of its worker given. */
function claimedAfter(workerDeaths: number): Claimed {
  const claimed = standInClaimed();
  return { ...claimed, job: { ...claimed.job, workerDeaths } };
}

/** A kind whose work is done at once, and whether it was called. */
function doneKind(): { kind: JobKind; isCalled: () => boolean } {
  let isCalled = false;
  const kind = kindOf('stand-in', async () => {
    isCalled = true;
    return { kind: 'done', write: async () => {} };
  });
  return { kind, isCalled: () => isCalled };
}

function reasonAfter(workerDeaths: number): string {
  return `its worker died ${workerDeaths} times in a row while it ran`;
}

test.each([MAX_WORKER_DEATHS, MAX_WORKER_DEATHS + 1])(
  'a job whose worker died %i times in a row is failed for good, its work not called',
  async (deaths) => {
    const { queue, calls } = standInQueue();
    const claimed = claimedAfter(deaths);
    const { kind, isCalled } = doneKind();

    await runJob(runner(queue, hub, onFault), runOf(claimed, kind));

    expect(isCalled()).toBe(false);
    const failure = { retry: false, reason: reasonAfter(deaths) };
    expect(calls).toEqual([{ operation: 'fail', args: [claimed, WORKER_DIED, failure] }]);
    const { id, workspaceId, kind: kindName, scope } = claimed.job;
    const payload = { id, kind: kindName, scope, code: WORKER_DIED, isFinal: true };
    expect(stored).toEqual([{ workspaceId, channel: WORK_CHANNEL, type: 'job.failed', payload }]);
    expect(heard.map((event) => event.type)).toEqual(['job.started', 'job.failed', 'job.ended']);
    expect(faults).toEqual([]);
  },
);

test('a count its caller changes after the call does not change the failure', async () => {
  const { queue, calls } = standInQueue();
  const claimed = claimedAfter(MAX_WORKER_DEATHS);
  const asClaimed = structuredClone(claimed);

  const running = runJob(runner(queue, hub, onFault), runOf(claimed, doneKind().kind));
  claimed.job.workerDeaths = MAX_WORKER_DEATHS + 3;
  await running;

  const failure = { retry: false, reason: reasonAfter(MAX_WORKER_DEATHS) };
  expect(calls).toEqual([{ operation: 'fail', args: [asClaimed, WORKER_DIED, failure] }]);
});

test('a job whose worker died one time fewer than the limit runs its work', async () => {
  const { queue, calls } = standInQueue();
  const { kind, isCalled } = doneKind();

  await runJob(runner(queue, hub, onFault), runOf(claimedAfter(MAX_WORKER_DEATHS - 1), kind));

  expect(isCalled()).toBe(true);
  expect(callsOf(calls, 'complete')).toHaveLength(1);
  expect(callsOf(calls, 'fail')).toEqual([]);
  expect(faults).toEqual([]);
});

test('a job at the limit whose run was stopped before it began is handed back, not failed', async () => {
  const { queue, calls } = standInQueue();
  const claimed = claimedAfter(MAX_WORKER_DEATHS);
  const stop = new AbortController();
  stop.abort(new Error('the run was stopped'));
  const { kind, isCalled } = doneKind();

  await runJob(runner(queue, hub, onFault), runOf(claimed, kind, { signal: stop.signal }));

  expect(isCalled()).toBe(false);
  expect(calls).toEqual([{ operation: 'handBack', args: [claimed] }]);
  expect(stored).toEqual([]);
  expect(faults).toEqual([]);
});

test('a failure for the deaths that cannot be recorded falls back to an internal one, tried again by the attempts rule', async () => {
  const refusal = new Error('the database refused the failure');
  let failures = 0;
  const { queue, calls } = standInQueue({
    fail: async (_claimed, _errorClass, options) => {
      failures += 1;
      if (failures === 1) {
        throw refusal;
      }
      return options.retry ? 'queued' : 'failed';
    },
  });
  const claimed = claimedAfter(MAX_WORKER_DEATHS);

  await runJob(runner(queue, hub, onFault), runOf(claimed, doneKind().kind));

  expect(callsOf(calls, 'fail').map((call) => call.args.slice(1))).toEqual([
    [WORKER_DIED, { retry: false, reason: reasonAfter(MAX_WORKER_DEATHS) }],
    ['internal', { retry: true }],
  ]);
  const message = expect.stringContaining('its end could not be recorded');
  expect(faults).toEqual([{ where: 'job', message, cause: refusal, jobId: claimed.job.id }]);
});

describe('on the database', () => {
  let queue: Queue;

  beforeEach(async () => {
    await emptyQueue(db);
    queue = createQueue(db);
  });

  test.each([
    { case: 'its fourth death in a row', deaths: MAX_WORKER_DEATHS },
    { case: 'a death after the claim that followed its fourth', deaths: MAX_WORKER_DEATHS + 1 },
  ])('a job is failed for good after $case, its work not called', async ({ deaths }) => {
    const id = await queue.enqueue(database.job('stand-in', 'scene-1'));
    // Each time a claim takes the job and its worker dies: the next leader's return gives it back.
    for (let death = 1; death <= deaths; death += 1) {
      expect((await claimOne(queue)).job.id).toBe(id);
      expect(await returnedByLead(queue)).toBe(1);
    }
    const claimed = await claimOne(queue);
    const { kind, isCalled } = doneKind();

    await runJob(runner(queue, hub, onFault), runOf(claimed, kind));

    expect(isCalled()).toBe(false);
    expect(await jobRow(db, id)).toMatchObject({
      status: 'failed',
      errorClass: WORKER_DIED,
      closedReason: reasonAfter(deaths),
      workerDeaths: deaths,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
      status: 'error',
      errorClass: WORKER_DIED,
    });
    const { workspaceId, kind: kindName, scope } = claimed.job;
    const payload = { id, kind: kindName, scope, code: WORKER_DIED, isFinal: true };
    expect(stored).toEqual([{ workspaceId, channel: WORK_CHANNEL, type: 'job.failed', payload }]);
    expect(faults).toEqual([]);
  });
});
