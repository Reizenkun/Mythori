import { setImmediate as turn } from 'node:timers/promises';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import { UNREADABLE_REASON } from '../../../../../errors/index.ts';
import type { EventHub, HubEvent, NewEvent } from '../../../../../events/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import {
  ABORT_LIMIT_MS,
  MAX_ATTEMPTS,
  runJob,
  SPLIT_FAILED,
} from '../../../../tools/dispatcher/run-job.ts';
import type { Fault, FaultSink, JobRunEnd, JobRunner } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { AttemptUsage, Claimed, Job, JobWrite, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import {
  attemptOf,
  claimOne,
  closeQueueDatabase,
  emptyQueue,
  heldRow,
  jobRow,
  LEASE_MS,
  LOCK_NOT_AVAILABLE,
  openQueueDatabase,
} from '../../../queue-database.ts';
import {
  faultList,
  gate,
  kindOf,
  recordingHub,
  runOf,
  until,
  withoutSilence,
} from '../work-bench.ts';

const KIND = 'check';
const SCOPE = 'scene-1';
// The scope of the job a kind's write adds, so that a test can tell whether the write was made.
const WRITTEN_SCOPE = 'written';
const USAGE: AttemptUsage = { modelId: 'model-a', outputTokens: 450, costUsd: 0.125 };
// A lease short enough that its beats, a third of it apart, come within a test.
const SHORT_LEASE_MS = 300;
// The two lock waits of five seconds each, the operation's and its fallback's, with room for a
// loaded machine; the row is held past them, counted from the first wait seen, and the test
// outlasts the hold.
const BOTH_WAITS_HOLD_MS = 30_000;
const BOTH_WAITS_TEST_TIMEOUT_MS = HELD_TEST_TIMEOUT_MS + BOTH_WAITS_HOLD_MS;

let database: QueueDatabase;
let db: Database;
let queue: Queue;
let hub: EventHub;
let stored: NewEvent[];
let heard: HubEvent[];
let refuse: (error: Error) => void;
let faults: Fault[];
let onFault: (fault: Fault) => void;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  queue = createQueue(db);
  ({ hub, stored, heard, refuse } = recordingHub());
  ({ faults, onFault } = faultList());
}, TEST_ROWS_TIMEOUT_MS);

const noWrite: JobWrite = async () => {};

/** The kind's write: a job of a scope of its own, through the operation's own transaction. */
const writeOtherJob: JobWrite = async (transaction) => {
  await transaction.insert(jobs).values({
    workspaceId: database.workspaceId,
    kind: 'record',
    scope: WRITTEN_SCOPE,
    status: 'queued',
  });
};

async function isWritten(): Promise<boolean> {
  const rows = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.scope, WRITTEN_SCOPE));
  return rows.length === 1;
}

/** A job of the kind claimed at the attempt given, with the lease given. */
async function claimedJob(attempt = 1, leaseMs = LEASE_MS): Promise<Claimed> {
  const id = await queue.enqueue(database.job(KIND, SCOPE));
  await db
    .update(jobs)
    .set({ attempts: attempt - 1 })
    .where(eq(jobs.id, id));
  if (leaseMs === LEASE_MS) {
    return await claimOne(queue);
  }
  const claimed = await queue.claim('w', {}, leaseMs);
  if (claimed === null) {
    throw new Error('no job was taken');
  }
  return claimed;
}

function runner(more: Partial<JobRunner> = {}): JobRunner {
  return { queue, hub, leaseMs: LEASE_MS, abortLimitMs: ABORT_LIMIT_MS, onFault, ...more };
}

function failedEvent(claimed: Claimed, code: string, isFinal: boolean): NewEvent {
  const { id, kind, scope } = claimed.job;
  return {
    workspaceId: database.workspaceId,
    channel: WORK_CHANNEL,
    type: 'job.failed',
    payload: { id, kind, scope, code, isFinal },
  };
}

function heardTypes(): string[] {
  return heard.map((event) => event.type);
}

/** A fault of the job, with the error behind it. */
function jobFault(claimed: Claimed, cause: unknown): Fault {
  return { where: 'job', message: expect.any(String), cause, jobId: claimed.job.id };
}

test('the work throws: the job is queued again as internal, and the error is a fault', async () => {
  const claimed = await claimedJob();
  const thrown = new Error('the work broke');
  const kind = kindOf(KIND, async () => {
    throw thrown;
  });

  await runJob(runner(), runOf(claimed, kind));

  expect(await jobRow(db, claimed.job.id)).toMatchObject({
    status: 'queued',
    attempts: 1,
    errorClass: 'internal',
  });
  expect(faults).toEqual([jobFault(claimed, thrown)]);
  expect(faults[0]?.message).toContain(thrown.message);
  expect(stored).toEqual([failedEvent(claimed, 'internal', false)]);
  expect(heardTypes()).toEqual(['job.started', 'job.failed', 'job.ended']);
});

// What the reason of a thrown object with no message of text reads.
const THROWN_OBJECT = 'a thrown object';

/** A proxy that throws on every touch, its kind included. */
function revokedProxy(): object {
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  return revocable.proxy;
}

/** An Error whose message throws when it is read. */
function unreadableMessage(): Error {
  const error = new Error('hidden');
  Object.defineProperty(error, 'message', {
    get() {
      throw new Error('no message');
    },
  });
  return error;
}

/** An aggregate with an empty message that holds itself as its inner reason. */
function holdingItself(): AggregateError {
  const error = new AggregateError([], '');
  error.errors = [error];
  return error;
}

test.each<{ case: string; thrown: () => unknown; reason: string }>([
  { case: 'an object with no prototype', thrown: () => Object.create(null), reason: THROWN_OBJECT },
  {
    case: 'an object whose toString throws',
    thrown: () => ({
      toString() {
        throw new Error('no text');
      },
    }),
    reason: THROWN_OBJECT,
  },
  { case: 'a revoked proxy', thrown: revokedProxy, reason: UNREADABLE_REASON },
  { case: 'an error whose message throws', thrown: unreadableMessage, reason: UNREADABLE_REASON },
  { case: 'an aggregate that holds itself', thrown: holdingItself, reason: UNREADABLE_REASON },
])(
  'the work throws $case: the job is queued again as internal, with one fault',
  async ({ thrown, reason }) => {
    const claimed = await claimedJob();
    const value = thrown();
    const kind = kindOf(KIND, async () => {
      throw value;
    });

    await expect(runJob(runner(), runOf(claimed, kind))).resolves.toEqual({ unheard: null });

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      errorClass: 'internal',
    });
    expect(faults).toHaveLength(1);
    expect(faults[0]?.cause).toBe(value);
    expect(faults[0]?.message.slice(-reason.length)).toBe(reason);
  },
);

test.each<{ case: string; work: (stop: AbortController) => JobKind['work'] }>([
  {
    case: 'throws',
    work: (stop) => async (context) => {
      stop.abort();
      context.signal.throwIfAborted();
      return { kind: 'done', write: noWrite };
    },
  },
  {
    case: 'returns a failure',
    work: (stop) => async () => {
      stop.abort();
      return { kind: 'failed', errorClass: 'model_error', usage: USAGE };
    },
  },
])(
  'the work $case after the run is stopped: the job is handed back, with no failure',
  async ({ work }) => {
    const claimed = await claimedJob();
    const stop = new AbortController();

    await runJob(runner(), runOf(claimed, kindOf(KIND, work(stop)), { signal: stop.signal }));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      errorClass: null,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'ok' });
    expect(stored).toEqual([]);
    expect(faults).toEqual([]);
    expect(heardTypes()).toEqual(['job.started', 'job.ended']);
  },
);

test('a failure returned after the stop keeps what the attempt spent', async () => {
  const claimed = await claimedJob();
  const stop = new AbortController();
  const kind = kindOf(KIND, async () => {
    stop.abort();
    return { kind: 'failed', errorClass: 'model_error', usage: USAGE };
  });

  await runJob(runner(), runOf(claimed, kind, { signal: stop.signal }));

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ costUsd: 0.125 });
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject(USAGE);
});

test('the work returns done after the run is stopped: the job is done', async () => {
  const claimed = await claimedJob();
  const stop = new AbortController();
  const kind = kindOf(KIND, async () => {
    stop.abort();
    return { kind: 'done', write: writeOtherJob };
  });

  await runJob(runner(), runOf(claimed, kind, { signal: stop.signal }));

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'done' });
  expect(await isWritten()).toBe(true);
  expect(faults).toEqual([]);
});

test('the beat moves the lease on while the job works', async () => {
  const claimed = await claimedJob(1, SHORT_LEASE_MS);
  const claimedLeaseMs = claimed.job.leaseUntil?.getTime() ?? Number.NaN;
  const held = gate();
  const kind = kindOf(KIND, async () => {
    await held.pass();
    return { kind: 'done', write: noWrite };
  });

  const running = runJob(runner({ leaseMs: SHORT_LEASE_MS }), runOf(claimed, kind));
  try {
    await until(held.isEntered, 'the work to start');
    await until(async () => {
      const leaseMs = (await jobRow(db, claimed.job.id)).leaseUntil?.getTime() ?? 0;
      return leaseMs > claimedLeaseMs;
    }, 'a beat to move the lease on');
  } finally {
    held.open();
    await running;
  }

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'done' });
  expect(withoutSilence(faults)).toEqual([]);
});

test('a job cancelled while it works: the next beat aborts its signal, and its end changes nothing', async () => {
  const claimed = await claimedJob(1, SHORT_LEASE_MS);
  const held = gate();
  let signal: AbortSignal | undefined;
  const kind = kindOf(KIND, async (context) => {
    signal = context.signal;
    await held.pass();
    return { kind: 'done', write: writeOtherJob, usage: USAGE };
  });

  const running = runJob(runner({ leaseMs: SHORT_LEASE_MS }), runOf(claimed, kind));
  try {
    await until(held.isEntered, 'the work to start');
    await queue.cancel(claimed.job.id);
    await until(() => signal?.aborted === true, "a beat to abort the job's signal");
  } finally {
    held.open();
    await running;
  }

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'cancelled', attemptId: null });
  expect(await isWritten()).toBe(false);
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'discarded' });
  expect(stored).toEqual([]);
  expect(withoutSilence(faults)).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test('a beat that throws is a fault, and the job ends in order', async () => {
  const claimed = await claimedJob();
  const beatError = new Error('the beat could not reach the database');
  const failingBeats: Queue = { ...queue, heartbeat: () => Promise.reject(beatError) };
  const held = gate();
  const kind = kindOf(KIND, async () => {
    await held.pass();
    return { kind: 'done', write: writeOtherJob };
  });

  const running = runJob(
    runner({ queue: failingBeats, leaseMs: SHORT_LEASE_MS }),
    runOf(claimed, kind),
  );
  try {
    await until(held.isEntered, 'the work to start');
    await until(() => faults.length > 0, 'a beat to fail');
  } finally {
    held.open();
    await running;
  }

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'done' });
  expect(await isWritten()).toBe(true);
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'ok' });
  for (const fault of faults) {
    expect(fault).toEqual(jobFault(claimed, beatError));
  }
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

/** The sink of a journal that cannot be written: it keeps each fault, then throws. */
const throwingSink: FaultSink = (fault) => {
  faults.push(fault);
  throw new Error('the journal could not be written');
};

const failingWrite: JobWrite = async () => {
  throw new Error('the write broke');
};

/** A job worked through beats that throw, with the throwing sink, until a beat has failed. */
async function workThroughFailingBeats(claimed: Claimed): Promise<JobRunEnd> {
  const beatError = new Error('the beat could not reach the database');
  const failingBeats: Queue = { ...queue, heartbeat: () => Promise.reject(beatError) };
  const held = gate();
  const kind = kindOf(KIND, async () => {
    await held.pass();
    return { kind: 'done', write: noWrite };
  });

  const running = runJob(
    runner({ queue: failingBeats, leaseMs: SHORT_LEASE_MS, onFault: throwingSink }),
    runOf(claimed, kind),
  );
  try {
    await until(held.isEntered, 'the work to start');
    await until(() => faults.length > 0, 'a beat to fail');
  } finally {
    held.open();
    await running;
  }
  return running;
}

test.each<{ case: string; run: (claimed: Claimed) => Promise<JobRunEnd>; row: Partial<Job> }>([
  {
    case: 'the work threw',
    run: (claimed) => {
      const kind = kindOf(KIND, async () => {
        throw new Error('the work broke');
      });
      return runJob(runner({ onFault: throwingSink }), runOf(claimed, kind));
    },
    row: { status: 'queued', attempts: 1, errorClass: 'internal' },
  },
  {
    case: 'the end could not be recorded',
    run: (claimed) => {
      const kind = kindOf(KIND, async () => ({ kind: 'done', write: failingWrite }));
      return runJob(runner({ onFault: throwingSink }), runOf(claimed, kind));
    },
    row: { status: 'queued', attempts: 1, errorClass: 'internal' },
  },
  { case: 'a beat failed', run: workThroughFailingBeats, row: { status: 'done' } },
])('a sink that throws when $case: the run ends, and its end is recorded', async ({ run, row }) => {
  const claimed = await claimedJob();
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    await expect(run(claimed)).resolves.toEqual({ unheard: null });
    // A rejection nobody handles is told after the turn it was made in.
    await turn();
    await turn();
  } finally {
    process.off('unhandledRejection', onRejection);
  }

  expect(await jobRow(db, claimed.job.id)).toMatchObject(row);
  expect(rejections).toEqual([]);
});

test.each([
  { attempt: 1, status: 'queued', closedReason: null, isFinal: false },
  { attempt: MAX_ATTEMPTS, status: 'failed', closedReason: SPLIT_FAILED, isFinal: true },
])(
  'halves the queue refuses, at attempt $attempt: the job ends as the fallback',
  async ({ attempt, status, closedReason, isFinal }) => {
    const claimed = await claimedJob(attempt);
    const kind = kindOf(
      KIND,
      async () => ({ kind: 'failed', errorClass: 'truncated', usage: USAGE }),
      { split: () => ['half', 'half'] },
    );

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status,
      errorClass: 'truncated',
      closedReason,
      costUsd: 0.125,
    });
    expect(faults).toEqual([jobFault(claimed, expect.any(Error))]);
    expect(faults[0]?.message).toContain('cannot split');
    expect(stored).toEqual([failedEvent(claimed, 'truncated', isFinal)]);
  },
);

test('a split function that throws ends as the same fallback', async () => {
  const claimed = await claimedJob();
  const splitError = new Error('the scope could not be read');
  const kind = kindOf(KIND, async () => ({ kind: 'failed', errorClass: 'truncated' }), {
    split: () => {
      throw splitError;
    },
  });

  await runJob(runner(), runOf(claimed, kind));

  expect(await jobRow(db, claimed.job.id)).toMatchObject({
    status: 'queued',
    errorClass: 'truncated',
  });
  expect(faults).toEqual([jobFault(claimed, splitError)]);
  expect(stored).toEqual([failedEvent(claimed, 'truncated', false)]);
});

test('a write that throws an ordinary error ends as internal, and nothing it wrote stays', async () => {
  const claimed = await claimedJob();
  const writeError = new Error('the write broke halfway');
  const brokenWrite: JobWrite = async (transaction) => {
    await writeOtherJob(transaction);
    throw writeError;
  };

  await runJob(
    runner(),
    runOf(
      claimed,
      kindOf(KIND, async () => ({ kind: 'done', write: brokenWrite, usage: USAGE })),
    ),
  );

  expect(await jobRow(db, claimed.job.id)).toMatchObject({
    status: 'queued',
    errorClass: 'internal',
    costUsd: 0.125,
  });
  expect(await isWritten()).toBe(false);
  expect(faults).toEqual([jobFault(claimed, writeError)]);
  expect(stored).toEqual([failedEvent(claimed, 'internal', false)]);
});

test('the operation and its fallback both throw: two faults, the job still running, its end sent', {
  timeout: BOTH_WAITS_TEST_TIMEOUT_MS,
}, async () => {
  const claimed = await claimedJob();
  const kind = kindOf(KIND, async () => ({ kind: 'done', write: writeOtherJob }));
  const held = heldRow(db, claimed.job.id, { heldAfterWaitMs: BOTH_WAITS_HOLD_MS });
  try {
    await held.locked;
    await runJob(runner(), runOf(claimed, kind));
  } finally {
    held.release();
    await held.done;
  }

  expect(faults).toHaveLength(2);
  for (const fault of faults) {
    expect(fault).toEqual(jobFault(claimed, expect.anything()));
    expect(fault).toHaveProperty('cause.cause.code', LOCK_NOT_AVAILABLE);
  }
  expect(await jobRow(db, claimed.job.id)).toMatchObject({
    status: 'running',
    attemptId: claimed.attemptId,
  });
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'running' });
  expect(await isWritten()).toBe(false);
  expect(stored).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test('a publish that rejects is a fault, and the job stands as recorded', async () => {
  const claimed = await claimedJob();
  const refusal = new Error('the events could not be stored');
  refuse(refusal);
  const kind = kindOf(KIND, async () => ({ kind: 'failed', errorClass: 'model_error' }));

  await runJob(runner(), runOf(claimed, kind));

  expect(await jobRow(db, claimed.job.id)).toMatchObject({
    status: 'queued',
    attempts: 1,
    errorClass: 'model_error',
  });
  const message = expect.stringContaining(`job.failed was not published: ${refusal.message}`);
  expect(faults).toEqual([{ where: 'event', message, cause: refusal, jobId: claimed.job.id }]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});

test("a lost attempt's failure publishes nothing", async () => {
  const claimed = await claimedJob();
  const held = gate();
  const kind = kindOf(KIND, async () => {
    await held.pass();
    return { kind: 'failed', errorClass: 'model_error' };
  });

  const running = runJob(runner(), runOf(claimed, kind));
  try {
    await until(held.isEntered, 'the work to start');
    await queue.cancel(claimed.job.id);
  } finally {
    held.open();
    await running;
  }

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'cancelled' });
  expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
    status: 'discarded',
    errorClass: 'model_error',
  });
  expect(stored).toEqual([]);
  expect(faults).toEqual([]);
  expect(heardTypes()).toEqual(['job.started', 'job.ended']);
});
