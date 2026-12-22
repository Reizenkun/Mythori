import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { jobAttempts, jobs, modelCalls, runs, workspaces } from '../../../database/index.ts';
import type { HubEvent } from '../../../events/index.ts';
import { createEventStore, EventHub } from '../../../events/index.ts';
import type {
  Fault,
  JobContext,
  JobKind,
  JobOutcome,
  Loop,
  WaitingRoles,
} from '../../../queue/index.ts';
import { createQueue, createRegistry, startLoop } from '../../../queue/index.ts';
import { createRunControl } from '../../../runs/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import type { ServiceStub, StubChatAnswer } from '../../../test-service/index.ts';
import { startServiceStub } from '../../../test-service/index.ts';
import type { ModelCalls } from '../../index.ts';
import { createModelCalls, waitingRoles } from '../../index.ts';
import type { CallsBench } from '../../types/calls-bench.ts';
import { closeCallsBench, openCallsBench } from '../calls-bench.ts';

// A role waits for its service while the queue's loop works a run: the real loop, calls, holds and
// events over one database, and services asked over HTTP. The holds are written and read by the
// bench's clock, which stands still until the test moves it: no pause ends by itself, however long
// a pass or a wait of the test takes.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';
const WORDS = 'The workers are resting.';
const UNAVAILABLE: StubChatAnswer = { kind: 'error', status: 503, message: WORDS };
const GOOD: StubChatAnswer = {
  kind: 'text',
  content: JSON.stringify({ items: [{ n: 1, text: 'first' }] }),
};

const KIND = 'asks the junior model';
const JOBS = 3;
// How many more times the loop reads that the role waits before the test says that nothing was
// claimed: it reads twice in a pass.
const MORE_READINGS = 5;
const LOOK_AGAIN_MS = 20;

/** The longest the test waits for one state: long, so that a loaded machine passes. */
const WAIT_MS = 30_000;
const POLL_MS = 20;
/** Past the longest stop of the loop: its drain limit of 45 s and two margins of 10 s. */
const STOP_TIMEOUT_MS = 70_000;
/** Past the test's six waits and the steps between them: a wait that runs out says what for. */
const TEST_TIMEOUT_MS = 7 * WAIT_MS + 70_000;

/** More events than the test's one run stores. */
const EVENTS_AT_MOST = 100;

let bench: CallsBench;
let loop: Loop | undefined;
const stubs: ServiceStub[] = [];

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

// The loop first: its jobs in hand may still ask a service.
afterEach(async () => {
  await loop?.stop();
  loop = undefined;
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
}, STOP_TIMEOUT_MS);

/** A service whose model is chosen for the field; it answers each request as `chat` says then. */
async function serviceOf(
  field: ModelField,
  modelId: string,
  chat: () => StubChatAnswer,
): Promise<ServiceStub> {
  const stub = await startServiceStub({ apiKey: KEY, models: [{ id: modelId }], chat });
  stubs.push(stub);
  await bench.choose(field, await bench.aServiceAt(stub.baseUrl, KEY), modelId);
  return stub;
}

/**
 * A service and a model of its own for every field but the junior one: a call of another role's
 * model leaves a request that names it. They fail as the junior's does, so that such a call leaves
 * the role waiting and the test comes to where it reads their requests.
 */
async function otherServices(): Promise<ServiceStub[]> {
  const others: ServiceStub[] = [];
  for (const field of modelField.options.filter((option) => option !== 'junior')) {
    others.push(await serviceOf(field, `model-of-${field}`, () => UNAVAILABLE));
  }
  return others;
}

/** Expects that no service but the junior's was asked, and that one for its chosen model alone. */
function expectOnlyJuniorAsked(junior: ServiceStub, others: ServiceStub[]): void {
  expect(others.flatMap((stub) => stub.requests)).toEqual([]);
  const modelsAsked = new Set(junior.requests.map(({ body }) => body?.model));
  expect([...modelsAsked]).toEqual([MODEL_ID]);
}

/** The kind whose work is one call of the junior model, its result read as a job kind reads it. */
function kindOver(calls: ModelCalls): JobKind {
  const work = async ({ claimed, signal }: JobContext): Promise<JobOutcome> => {
    const attempt = calls.ofAttempt(claimed);
    const result = await attempt.call({
      field: 'junior',
      system: 'Translate each line.',
      user: '1. one',
      schema: translationChunkOutput,
      timeoutMs: WAIT_MS,
      signal,
    });
    const usage = attempt.usage();
    switch (result.kind) {
      case 'ok':
        return { kind: 'done', write: async () => {}, usage };
      case 'failed':
        return { kind: 'failed', errorClass: result.classified.errorClass, usage };
      case 'waits':
      case 'aborted':
        return { kind: 'handBack', usage };
    }
  };
  return { name: KIND, role: 'junior', work };
}

/** A run of the bench's workspace with JOBS jobs of the kind, and the loop that works it. */
async function startWork() {
  const { db, workspaceId, masterKey, clock } = bench;
  const hub = new EventHub(createEventStore(db));
  const now = (): number => clock.now;
  const calls = createModelCalls({
    db,
    masterKey,
    hub,
    now,
    onFault: (fault) => bench.faults.push(fault),
  });
  const queue = createQueue(db);
  const jobIds: number[] = [];
  for (let scope = 1; scope <= JOBS; scope += 1) {
    jobIds.push(await queue.enqueue({ workspaceId, kind: KIND, scope: `scope-${scope}` }));
  }
  const control = createRunControl({ db, hub });
  const run = await control.start({ workspaceId, startedBy: await ownerId() });
  let waitingReadings = 0;
  const waiting: WaitingRoles = async (asked) => {
    const fields = await waitingRoles(db, asked, new Date(now()));
    if (fields.includes('junior')) {
      waitingReadings += 1;
    }
    return fields;
  };
  const loopFaults: Fault[] = [];
  loop = startLoop({
    queue,
    control,
    registry: createRegistry([kindOver(calls)]),
    hub,
    limits: async () => ({}),
    waiting,
    worker: 'loop',
    onFault: (fault) => loopFaults.push(fault),
    timing: { lookAgainMs: LOOK_AGAIN_MS },
  });
  return {
    runId: run.id,
    jobIds,
    loopFaults,
    /** How many times the loop was answered that the junior role waits. */
    waitingReadings: () => waitingReadings,
    stored: () => hub.store.page({ workspaceId, channels: null }, 0, EVENTS_AT_MOST),
  };
}

async function ownerId(): Promise<string> {
  const [workspace] = await bench.db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, bench.workspaceId));
  if (workspace === undefined) {
    throw new Error('the bench has no workspace');
  }
  return workspace.ownerId;
}

/** Waits until the check holds, for WAIT_MS at most; then fails with what it waited for. */
async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  await vi.waitFor(
    async () => {
      if (!(await check())) {
        throw new Error(`waited ${WAIT_MS} ms for ${what}`);
      }
    },
    { timeout: WAIT_MS, interval: POLL_MS },
  );
}

async function jobsAsStored(ids: number[]) {
  return await bench.db
    .select({ status: jobs.status, attempts: jobs.attempts })
    .from(jobs)
    .where(inArray(jobs.id, ids));
}

async function attemptsOf(ids: number[]) {
  return await bench.db
    .select({ status: jobAttempts.status })
    .from(jobAttempts)
    .where(inArray(jobAttempts.jobId, ids));
}

/** The jobs' rows in the log of calls, in the order they were written. */
async function callsOf(ids: number[]) {
  return await bench.db
    .select({ outcome: modelCalls.outcome, response: modelCalls.response })
    .from(modelCalls)
    .innerJoin(jobAttempts, eq(jobAttempts.attemptId, modelCalls.attemptId))
    .where(inArray(jobAttempts.jobId, ids))
    .orderBy(asc(modelCalls.id));
}

async function runState(id: number): Promise<string | undefined> {
  const [run] = await bench.db.select({ state: runs.state }).from(runs).where(eq(runs.id, id));
  return run?.state;
}

function ofRoles(events: HubEvent[]): Pick<HubEvent, 'type' | 'payload'>[] {
  return events
    .filter(({ type }) => type.startsWith('role.'))
    .map(({ type, payload }) => ({ type, payload }));
}

test('jobs of a role whose service failed stay queued while the role waits, call no other model, and are done once the service answers again', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  let isServiceUp = false;
  const junior = await serviceOf('junior', MODEL_ID, () => (isServiceUp ? GOOD : UNAVAILABLE));
  const others = await otherServices();
  const work = await startWork();
  const { jobIds } = work;
  const held = { type: 'role.hold', payload: { field: 'junior', reason: 'transient' } };

  await until('the event of the hold of junior', async () =>
    (await work.stored()).some(({ type }) => type === 'role.hold'),
  );
  // A pass awaits each of its claims, and passes do not overlap: once the loop has read that the
  // role waits, no claim made on an earlier reading is still out.
  await until('the loop to read that junior waits', () => work.waitingReadings() > 0);
  await until('every job to be handed back', async () => {
    const isQueued = (await jobsAsStored(jobIds)).every(({ status }) => status === 'queued');
    return isQueued && (await attemptsOf(jobIds)).every(({ status }) => status !== 'running');
  });

  const spent = async () => ({
    requests: junior.requests.length,
    attempts: (await attemptsOf(jobIds)).length,
  });
  const spentBefore = await spent();
  const readingsBefore = work.waitingReadings();
  await until(
    `${MORE_READINGS} more readings that junior waits`,
    () => work.waitingReadings() >= readingsBefore + MORE_READINGS,
  );

  expect(await spent()).toEqual(spentBefore);
  expect(spentBefore.requests).toBeGreaterThan(0);
  // One for each job at most: a call writes the role's hold before its job is handed back, and the
  // job's next attempt finds the hold.
  expect(spentBefore.requests).toBeLessThanOrEqual(JOBS);
  expectOnlyJuniorAsked(junior, others);
  expect(await jobsAsStored(jobIds)).toEqual(
    Array.from({ length: JOBS }, () => ({ status: 'queued', attempts: 0 })),
  );
  expect(await runState(work.runId)).toBe('running');
  const events = await work.stored();
  expect(ofRoles(events)).toEqual([held]);
  expect(events.map(({ type }) => type)).not.toContain('job.failed');
  const hold = await bench.holdOfField('junior');
  expect(hold?.detail).toContain(WORDS);
  if (!hold?.retryAt) {
    throw new Error('the hold of junior names no time to try again');
  }

  isServiceUp = true;
  bench.clock.now = hold.retryAt.getTime() + 1;
  await until('every job to be done', async () =>
    (await jobsAsStored(jobIds)).every(({ status }) => status === 'done'),
  );
  await until('the event of the release of junior', async () =>
    (await work.stored()).some(({ type }) => type === 'role.released'),
  );

  expect(await bench.holdOfField('junior')).toBeNull();
  expect(ofRoles(await work.stored())).toEqual([
    held,
    { type: 'role.released', payload: { field: 'junior' } },
  ]);
  expectOnlyJuniorAsked(junior, others);
  const calls = await callsOf(jobIds);
  expect(calls.filter(({ outcome }) => outcome !== 'ok')).toEqual(
    Array.from({ length: spentBefore.requests }, () => ({
      outcome: 'transient',
      response: expect.stringContaining(WORDS),
    })),
  );
  expect(calls.filter(({ outcome }) => outcome === 'ok')).toHaveLength(JOBS);
  expect(work.loopFaults).toEqual([]);
  expect(bench.faults).toEqual([]);
});
