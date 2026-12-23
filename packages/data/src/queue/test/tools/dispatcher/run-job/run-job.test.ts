import { randomUUID } from 'node:crypto';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { jobs } from '../../../../../database/index.ts';
import type { EventHub, HubEvent, NewEvent } from '../../../../../events/index.ts';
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
import { SPLIT_REASON } from '../../../../tools/split-reason.ts';
import { StaleBasisError } from '../../../../tools/stale-basis.ts';
import type { Fault, JobRunner } from '../../../../types/dispatcher.ts';
import type { JobContext, JobKind, JobOutcome } from '../../../../types/kinds.ts';
import type {
  AttemptUsage,
  Claimed,
  JobBasis,
  JobCheckpoint,
  JobWrite,
  Queue,
} from '../../../../types/queue.ts';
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
import { faultList, gate, kindOf, recordingHub, runOf, until } from '../work-bench.ts';

const KIND = 'check';
const SCOPE = 'scene-1';
// The scope of the job a kind's write adds, so that a test can tell whether the write was made.
const WRITTEN_SCOPE = 'written';
const USAGE: AttemptUsage = {
  modelId: 'model-a',
  inputTokens: 1200,
  outputTokens: 450,
  costUsd: 0.125,
  calls: 3,
};
const STALE_REASON = 'card 1 is now 2';
const FAILURE_REASON = 'the service refused the text';
const FAILURE: JobOutcome = { kind: 'failed', errorClass: 'model_error', reason: FAILURE_REASON };
// A short limit on the work after the stop. The row waits for the run's end through until, with
// no bound of its own: the timer, the fault and the hand-back's transaction run after the limit.
const SHORT_ABORT_LIMIT_MS = 50;

let database: QueueDatabase;
let db: Database;
let queue: Queue;
let hub: EventHub;
let stored: NewEvent[];
let heard: HubEvent[];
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
  ({ hub, stored, heard } = recordingHub());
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

/** A job of the kind claimed at the attempt given: the earlier attempts are counted on its row. */
async function claimedJob(attempt = 1): Promise<Claimed> {
  const id = await queue.enqueue(database.job(KIND, SCOPE));
  await db
    .update(jobs)
    .set({ attempts: attempt - 1 })
    .where(eq(jobs.id, id));
  return await claimOne(queue);
}

function runner(more: Partial<JobRunner> = {}): JobRunner {
  return { queue, hub, leaseMs: LEASE_MS, abortLimitMs: ABORT_LIMIT_MS, onFault, ...more };
}

/** A kind whose work returns what the function gives, with the split given. */
function kindReturning(
  outcome: () => ReturnType<JobKind['work']>,
  split?: JobKind['split'],
): JobKind {
  return kindOf(KIND, outcome, { split });
}

function identityOf(claimed: Claimed): { id: number; kind: string; scope: string } {
  return { id: claimed.job.id, kind: claimed.job.kind, scope: claimed.job.scope };
}

function storedEvent(type: string, payload: unknown): NewEvent {
  return { workspaceId: database.workspaceId, channel: WORK_CHANNEL, type, payload };
}

/** Every event the hub sent, in order, with whether it was stored. */
function sent(): { type: string; payload: unknown; isStored: boolean; workspaceId: string }[] {
  return heard.map((event) => ({
    type: event.type,
    payload: event.payload,
    isStored: event.id !== null,
    workspaceId: event.workspaceId,
  }));
}

/** The fleeting start and end of the job, around the stored events given. */
function startAndEnd(
  claimed: Claimed,
  between: { type: string; payload: unknown }[] = [],
): ReturnType<typeof sent> {
  const workspaceId = database.workspaceId;
  const identity = identityOf(claimed);
  return [
    { type: 'job.started', payload: identity, isStored: false, workspaceId },
    ...between.map((event) => ({ ...event, isStored: true, workspaceId })),
    { type: 'job.ended', payload: identity, isStored: false, workspaceId },
  ];
}

describe('the work returns', () => {
  test('done: the write is made, the job is done and its attempt ends ok with what it spent', async () => {
    const claimed = await claimedJob();
    const kind = kindReturning(async () => ({ kind: 'done', write: writeOtherJob, usage: USAGE }));

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'done',
      errorClass: null,
      costUsd: 0.125,
    });
    expect(await isWritten()).toBe(true);
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'ok', ...USAGE });
    expect(sent()).toEqual(startAndEnd(claimed));
    expect(heard.every((event) => event.channel === WORK_CHANNEL)).toBe(true);
    expect(stored).toEqual([]);
    expect(faults).toEqual([]);
  });

  test('done with a stale write: the job is closed with the reason, and no failure is published', async () => {
    const claimed = await claimedJob();
    const staleWrite: JobWrite = async () => {
      throw new StaleBasisError(STALE_REASON);
    };

    await runJob(
      runner(),
      runOf(
        claimed,
        kindReturning(async () => ({ kind: 'done', write: staleWrite })),
      ),
    );

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'superseded',
      closedReason: STALE_REASON,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'ok' });
    expect(sent()).toEqual(startAndEnd(claimed));
    expect(faults).toEqual([]);
  });

  test('hand back: the job waits again with its count of attempts started over', async () => {
    const claimed = await claimedJob();

    await runJob(
      runner(),
      runOf(
        claimed,
        kindReturning(async () => ({ kind: 'handBack', usage: USAGE })),
      ),
    );

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      attemptId: null,
      costUsd: 0.125,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({ status: 'ok', ...USAGE });
    expect(sent()).toEqual(startAndEnd(claimed));
    expect(faults).toEqual([]);
  });

  test('a failure at the first attempt is queued again and announced as not final', async () => {
    const claimed = await claimedJob();
    const kind = kindReturning(async () => ({ ...FAILURE, usage: USAGE }));

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      errorClass: 'model_error',
      closedReason: null,
      costUsd: 0.125,
    });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject({
      status: 'error',
      errorClass: 'model_error',
    });
    const failed = { ...identityOf(claimed), code: 'model_error', isFinal: false };
    expect(stored).toEqual([storedEvent('job.failed', failed)]);
    expect(sent()).toEqual(startAndEnd(claimed, [{ type: 'job.failed', payload: failed }]));
    expect(faults).toEqual([]);
  });

  test('a failure at the last attempt stands and is announced as final', async () => {
    const claimed = await claimedJob(MAX_ATTEMPTS);
    expect(claimed.job.attempts).toBe(MAX_ATTEMPTS);
    const kind = kindReturning(async () => FAILURE);

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'failed',
      errorClass: 'model_error',
      closedReason: FAILURE_REASON,
    });
    const failed = { ...identityOf(claimed), code: 'model_error', isFinal: true };
    expect(stored).toEqual([storedEvent('job.failed', failed)]);
  });

  test('a cut-off answer with a split divides the job into two waiting halves', async () => {
    const claimed = await claimedJob();
    const kind = kindReturning(
      async () => ({ kind: 'failed', errorClass: 'truncated', usage: USAGE }),
      (job) => [`${job.scope}/1`, `${job.scope}/2`],
    );

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'superseded',
      closedReason: SPLIT_REASON,
      costUsd: 0.125,
    });
    const halves = await db
      .select({ id: jobs.id, scope: jobs.scope, status: jobs.status })
      .from(jobs)
      .where(eq(jobs.parentId, claimed.job.id))
      .orderBy(asc(jobs.id));
    expect(halves.map(({ scope, status }) => ({ scope, status }))).toEqual([
      { scope: `${SCOPE}/1`, status: 'queued' },
      { scope: `${SCOPE}/2`, status: 'queued' },
    ]);
    const split = { id: claimed.job.id, halves: halves.map((half) => half.id) };
    expect(stored).toEqual([storedEvent('job.split', split)]);
    expect(faults).toEqual([]);
  });

  test.each([
    { case: 'no split', split: undefined },
    { case: 'a split that gives null', split: () => null },
  ])('a cut-off answer with $case stands as failed, with nowhere to split', async ({ split }) => {
    const claimed = await claimedJob();
    const kind = kindReturning(async () => ({ kind: 'failed', errorClass: 'truncated' }), split);

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'failed',
      errorClass: 'truncated',
      closedReason: NOWHERE_TO_SPLIT,
    });
    const failed = { ...identityOf(claimed), code: 'truncated', isFinal: true };
    expect(stored).toEqual([storedEvent('job.failed', failed)]);
    expect(faults).toEqual([]);
  });
});

/** A write that throws: the job's end cannot be recorded. */
const failingWrite: JobWrite = async () => {
  throw new Error('disk full');
};

// Ends that would give a job up, and the class its failure is announced with.
const GIVING_UP: { case: string; attempt: number; outcome: JobOutcome; code: string }[] = [
  {
    case: 'a failure at the last attempt',
    attempt: MAX_ATTEMPTS,
    outcome: { kind: 'failed', errorClass: 'model_error' },
    code: 'model_error',
  },
  {
    case: 'a cut-off answer with nowhere to split',
    attempt: 1,
    outcome: { kind: 'failed', errorClass: 'truncated' },
    code: 'truncated',
  },
  {
    case: 'an end that cannot be recorded at the last attempt',
    attempt: MAX_ATTEMPTS,
    outcome: { kind: 'done', write: failingWrite },
    code: 'internal',
  },
];

describe('a job asked to run again while it works', () => {
  test.each(GIVING_UP)(
    '$case starts over, announced as not final',
    async ({ attempt, outcome, code }) => {
      const claimed = await claimedJob(attempt);
      const held = gate();
      const kind = kindOf(KIND, async () => {
        await held.pass();
        return outcome;
      });

      const running = runJob(runner(), runOf(claimed, kind));
      try {
        await until(held.isEntered, 'the work to start');
        await queue.requeue(database.job(KIND, SCOPE));
      } finally {
        held.open();
        await running;
      }

      expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'queued', attempts: 0 });
      const failed = { ...identityOf(claimed), code, isFinal: false };
      expect(stored).toEqual([storedEvent('job.failed', failed)]);
    },
  );
});

describe('a work that ignores its stop', () => {
  test('is given up after the limit, and its job is claimed again', async () => {
    const claimed = await claimedJob();
    const stop = new AbortController();
    const held = gate();
    let context: JobContext | undefined;
    const kind = kindOf(KIND, async (given) => {
      context = given;
      await held.pass();
      return { kind: 'done', write: writeOtherJob };
    });

    let isSettled = false;
    const running = runJob(
      runner({ abortLimitMs: SHORT_ABORT_LIMIT_MS }),
      runOf(claimed, kind, { signal: stop.signal }),
    ).then(() => {
      isSettled = true;
    });
    try {
      await until(held.isEntered, 'the work to start');
      stop.abort();
      await until(() => isSettled, 'the job to be given up');

      expect(await jobRow(db, claimed.job.id)).toMatchObject({
        status: 'queued',
        attempts: 0,
        attemptId: null,
        leaseUntil: null,
      });
      const next = await claimOne(queue);
      expect(next.job.id).toBe(claimed.job.id);
      expect(await context?.checkpoint({ line: 1 }, noWrite)).toBe(false);
    } finally {
      held.open();
      await running;
    }
  });
});

describe('the context', () => {
  test('a checkpoint is written, and gives false once the job is cancelled', async () => {
    const claimed = await claimedJob();
    let isLateWriteMade = false;
    const answers: boolean[] = [];
    const kind = kindOf(KIND, async (context) => {
      answers.push(await context.checkpoint({ line: 40 }, writeOtherJob));
      await queue.cancel(context.claimed.job.id);
      answers.push(
        await context.checkpoint({ line: 80 }, async () => {
          isLateWriteMade = true;
        }),
      );
      return { kind: 'handBack' };
    });

    await runJob(runner(), runOf(claimed, kind));

    expect(answers).toEqual([true, false]);
    expect(await jobRow(db, claimed.job.id)).toMatchObject({
      status: 'cancelled',
      checkpoint: { line: 40 },
    });
    expect(await isWritten()).toBe(true);
    expect(isLateWriteMade).toBe(false);
  });

  test("shouldHandBack is the run's", async () => {
    const claimed = await claimedJob();
    let isPausing = false;
    const answers: boolean[] = [];
    const kind = kindOf(KIND, async (context) => {
      answers.push(context.shouldHandBack());
      isPausing = true;
      answers.push(context.shouldHandBack());
      return { kind: 'handBack' };
    });

    await runJob(runner(), runOf(claimed, kind, { shouldHandBack: () => isPausing }));

    expect(answers).toEqual([false, true]);
  });
});

describe('what the run takes from others is kept as it was given', () => {
  test('a claim changed by its caller and by the work is recorded and announced as claimed', async () => {
    const claimed = await claimedJob();
    const identity = identityOf(claimed);
    const attemptId = claimed.attemptId;
    const held = gate();
    const kind = kindOf(KIND, async (context) => {
      context.claimed.attemptId = randomUUID();
      context.claimed.job.attempts = MAX_ATTEMPTS;
      await held.pass();
      return { kind: 'failed', errorClass: 'model_error' };
    });

    const running = runJob(runner(), runOf(claimed, kind));
    try {
      await until(held.isEntered, 'the work to start');
      claimed.attemptId = randomUUID();
      claimed.job.id += 1000;
      claimed.job.scope = 'another scope';
      claimed.job.attempts = MAX_ATTEMPTS;
    } finally {
      held.open();
      await running;
    }

    expect(await jobRow(db, identity.id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      errorClass: 'model_error',
    });
    expect(await attemptOf(db, attemptId)).toMatchObject({ status: 'error' });
    const failed = { ...identity, code: 'model_error', isFinal: false };
    expect(stored).toEqual([storedEvent('job.failed', failed)]);
    expect(heard.at(-1)?.payload).toEqual(identity);
  });

  test('a basis and a checkpoint changed by the caller and by the work reach the split as claimed', async () => {
    const basis: JobBasis = { card: '1', term: '1' };
    const checkpoint: JobCheckpoint = { line: 40, part: 1 };
    await queue.enqueue(database.job(KIND, SCOPE, { basis }));
    const first = await claimOne(queue);
    expect(await queue.checkpoint(first, checkpoint, noWrite)).toBe(true);
    expect(await queue.handBack(first)).toBe(true);
    const claimed = await claimOne(queue);
    expect(claimed.job).toMatchObject({ basis, checkpoint });
    const held = gate();
    let given: unknown;
    const kind = kindOf(
      KIND,
      async (context) => {
        (context.claimed.job.basis as JobBasis).term = 'changed by the work';
        (context.claimed.job.checkpoint as JobCheckpoint).part = 2;
        await held.pass();
        return { kind: 'failed', errorClass: 'truncated' };
      },
      {
        split: (job) => {
          given = structuredClone({ basis: job.basis, checkpoint: job.checkpoint });
          return [`${job.scope}/1`, `${job.scope}/2`];
        },
      },
    );

    const running = runJob(runner(), runOf(claimed, kind));
    try {
      await until(held.isEntered, 'the work to start');
      (claimed.job.basis as JobBasis).card = 'changed by the caller';
      (claimed.job.checkpoint as JobCheckpoint).line = 80;
    } finally {
      held.open();
      await running;
    }

    expect(given).toEqual({ basis, checkpoint });
    expect(faults).toEqual([]);
  });

  test('what the work spent is recorded as it returned it, though the kind changes it after', async () => {
    const claimed = await claimedJob();
    const usage: AttemptUsage = { ...USAGE };
    // The kind's write runs inside the recording, after the work has returned.
    const changingWrite: JobWrite = async () => {
      usage.costUsd = 99;
      usage.modelId = 'model-b';
    };

    await runJob(
      runner(),
      runOf(
        claimed,
        kindReturning(async () => ({ kind: 'done', write: changingWrite, usage })),
      ),
    );

    expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'done', costUsd: 0.125 });
    expect(await attemptOf(db, claimed.attemptId)).toMatchObject(USAGE);
  });

  test("a checkpoint after the work changed its claim's attempt is written under the run's own", async () => {
    const claimed = await claimedJob();
    const answers: boolean[] = [];
    const kind = kindOf(KIND, async (context) => {
      context.claimed.attemptId = randomUUID();
      answers.push(await context.checkpoint({ line: 40 }, noWrite));
      return { kind: 'handBack' };
    });

    await runJob(runner(), runOf(claimed, kind));

    expect(answers).toEqual([true]);
    expect(await jobRow(db, claimed.job.id)).toMatchObject({ checkpoint: { line: 40 } });
  });

  test('a checkpoint changed after the call is written as it was given', async () => {
    const claimed = await claimedJob();
    const kind = kindOf(KIND, async (context) => {
      const where = { line: 40 };
      const written = context.checkpoint(where, noWrite);
      where.line = 80;
      await written;
      return { kind: 'handBack' };
    });

    await runJob(runner(), runOf(claimed, kind));

    expect(await jobRow(db, claimed.job.id)).toMatchObject({ checkpoint: { line: 40 } });
  });
});

test('a hub listener that throws on the start is an event fault, and the job is done', async () => {
  const claimed = await claimedJob();
  const listenerError = new Error('the listener broke');
  hub.subscribe((event) => {
    if (event.type === 'job.started') {
      throw listenerError;
    }
  });

  await runJob(
    runner(),
    runOf(
      claimed,
      kindReturning(async () => ({ kind: 'done', write: noWrite })),
    ),
  );

  expect(await jobRow(db, claimed.job.id)).toMatchObject({ status: 'done' });
  expect(faults).toEqual([
    expect.objectContaining({ where: 'event', cause: listenerError, jobId: claimed.job.id }),
  ]);
});
