import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  events,
  jobAttempts,
  jobs,
  modelCalls,
  runs,
  workspaces,
} from '../../../database/index.ts';
import type { HubEvent } from '../../../events/index.ts';
import { createEventStore, EventHub } from '../../../events/index.ts';
import type { StructuredCallResult, structuredCall } from '../../../model-layer/index.ts';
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
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import type { ServiceStub, StubChatAnswer } from '../../../test-service/index.ts';
import { startServiceStub } from '../../../test-service/index.ts';
import type { ModelCalls } from '../../index.ts';
import { createModelCalls, roleWaits } from '../../index.ts';
import type { CallsBench } from '../../types/calls-bench.ts';
import { CLOCK_START_MS, closeCallsBench, openCallsBench } from '../calls-bench.ts';

// A role waits for its service while the queue's loop works a run: the real loop, calls, holds and
// events over one database. The first test asks its services over HTTP; in the others a stand-in
// answers in place of the request. The holds are written and read by the bench's clock, which
// stands still until the test moves it: no pause ends by itself, however long a pass or a wait of
// the test takes.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';
const WORDS = 'The workers are resting.';
const UNAVAILABLE: StubChatAnswer = { kind: 'error', status: 503, message: WORDS };
const GOOD_DATA = { items: [{ n: 1, text: 'first' }] };
const GOOD: StubChatAnswer = { kind: 'text', content: JSON.stringify(GOOD_DATA) };

type CallResult = StructuredCallResult<unknown>;

/** What the stand-in answers: the text asked for, or a refusal whose words repeat the key. */
const ANSWERED: CallResult = { kind: 'ok', data: GOOD_DATA, usage: { ms: 1 } };
const REFUSED: CallResult = {
  kind: 'failed',
  classified: { errorClass: 'transient', detail: 'HTTP 503' },
  errorBody: `The key ${KEY} is refused. ${WORDS}`,
  usage: { ms: 1 },
};
/** The address of the stand-in's service: nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

const KIND = 'asks the junior model';
const SCOPES = ['scope-1', 'scope-2', 'scope-3'];
const JOBS = SCOPES.length;
// How many more times the loop reads that the role waits before the test says that nothing was
// claimed: it reads twice in a pass.
const MORE_READINGS = 5;
const LOOK_AGAIN_MS = 20;

/** The longest the test waits for one state: long, so that a loaded machine passes. */
const WAIT_MS = 30_000;
const POLL_MS = 20;
/** Past the longest stop of the loop: its drain limit of 45 s and two margins of 10 s. */
const STOP_TIMEOUT_MS = 70_000;
/**
 * Past the eight waits of the test that has the most, and past five and two stops of the loop, with
 * the steps between them: a wait that runs out says what for.
 */
const TEST_TIMEOUT_MS = 8 * WAIT_MS + STOP_TIMEOUT_MS;
/** The limit of the hook that empties the tables. */
const CLEARING_LIMIT_MS = 30_000;

/** More events than a test's one run stores. */
const EVENTS_AT_MOST = 100;

let bench: CallsBench;
let loop: Loop | undefined;
const stubs: ServiceStub[] = [];

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

// Every test has the only run of the workspace, and the only events.
beforeEach(async () => {
  bench.clock.now = CLOCK_START_MS;
  bench.faults.splice(0);
  await bench.db.execute(sql`truncate ${runs}, ${jobs}, ${events} restart identity cascade`);
  await bench.clearHolds();
  await bench.clearChoices();
}, CLEARING_LIMIT_MS);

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

/**
 * A stand-in for the request to the junior model, which answers by the asking job's scope. It keeps
 * the scopes in the order they were asked.
 */
async function standIn(answerTo: (scope: string) => CallResult | Promise<CallResult>) {
  await bench.choose('junior', await bench.aServiceAt(ADDRESS, KEY), MODEL_ID);
  const requests: string[] = [];
  const call = async ({ user }: { user: string }): Promise<CallResult> => {
    requests.push(user);
    return await answerTo(user);
  };
  return { requests, call: call as unknown as typeof structuredCall };
}

/**
 * The kind whose work is one call of the junior model with the job's scope as its text, its result
 * read as a job kind reads it.
 */
function kindOver(calls: ModelCalls): JobKind {
  const work = async ({ claimed, signal }: JobContext): Promise<JobOutcome> => {
    const attempt = calls.ofAttempt(claimed);
    const result = await attempt.call({
      field: 'junior',
      system: 'Translate each line.',
      user: claimed.job.scope,
      schema: translationChunkOutput,
      timeoutMs: WAIT_MS,
      signal,
    });
    const usage = attempt.usage();
    switch (result.kind) {
      case 'ok':
        return { kind: 'done', write: async () => {}, usage };
      case 'failed':
        return {
          kind: 'failed',
          errorClass: result.classified.errorClass,
          reason: result.reason,
          usage,
        };
      case 'waits':
      case 'aborted':
        return { kind: 'handBack', usage };
    }
  };
  return { name: KIND, role: 'junior', work };
}

/** A run of the bench's workspace with a job of the kind for each scope, the first claimed first. */
async function startRun(scopes: readonly string[]) {
  const { db, workspaceId } = bench;
  const queue = createQueue(db);
  const jobIds: number[] = [];
  for (const scope of scopes) {
    jobIds.push(await queue.enqueue({ workspaceId, kind: KIND, scope }));
  }
  const hub = new EventHub(createEventStore(db));
  const run = await createRunControl({ db, hub }).start({
    workspaceId,
    startedBy: await ownerId(),
  });
  return {
    runId: run.id,
    jobIds,
    stored: () => hub.store.page({ workspaceId, channels: null }, 0, EVENTS_AT_MOST),
  };
}

/**
 * The queue's loop and the model calls over the bench's database, made anew as at a start of the
 * program. `call` stands in for the request, and the junior role makes `atOnce` calls at once.
 */
function startProgram(more: { call?: typeof structuredCall; atOnce?: number } = {}) {
  const { db, masterKey, clock } = bench;
  const hub = new EventHub(createEventStore(db));
  const now = (): number => clock.now;
  const calls = createModelCalls({
    db,
    masterKey,
    hub,
    now,
    onFault: (fault) => bench.faults.push(fault),
    call: more.call,
  });
  let waitingReadings = 0;
  const waiting: WaitingRoles = async (asked) => {
    const waits = await roleWaits(db, asked, new Date(now()));
    if (waits.some(({ field, isWaiting }) => field === 'junior' && isWaiting)) {
      waitingReadings += 1;
    }
    return waits;
  };
  const loopFaults: Fault[] = [];
  const started = startLoop({
    queue: createQueue(db),
    control: createRunControl({ db, hub }),
    registry: createRegistry([kindOver(calls)]),
    hub,
    limits: async () => ({ junior: more.atOnce }),
    waiting,
    worker: 'loop',
    onFault: (fault) => loopFaults.push(fault),
    timing: { lookAgainMs: LOOK_AGAIN_MS },
  });
  loop = started;
  return {
    loopFaults,
    /** How many times the loop was answered that the junior role waits. */
    waitingReadings: () => waitingReadings,
    stop: () => started.stop(),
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
  const work = { ...(await startRun(SCOPES)), ...startProgram() };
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

type StartedRun = Awaited<ReturnType<typeof startRun>>;

/** The jobs of the run as stored, by their scope. */
async function jobsByScope({ runId, jobIds }: StartedRun) {
  const rows = await bench.db.select().from(jobs).where(inArray(jobs.id, jobIds));
  expect(rows.every((row) => row.runId === null || row.runId === runId)).toBe(true);
  return new Map(rows.map((row) => [row.scope, row]));
}

/** How many attempts were made at the job of the scope. */
async function attemptsAt({ jobIds }: StartedRun, scope: string): Promise<number> {
  const ofScope = and(inArray(jobs.id, jobIds), eq(jobs.scope, scope));
  const rows = await bench.db
    .select({ attemptId: jobAttempts.attemptId })
    .from(jobAttempts)
    .innerJoin(jobs, eq(jobs.id, jobAttempts.jobId))
    .where(ofScope);
  return rows.length;
}

/** The stored failures of the run's jobs, in their order. */
async function failuresOf(work: StartedRun): Promise<unknown[]> {
  const stored = await work.stored();
  return stored.filter(({ type }) => type === 'job.failed').map(({ payload }) => payload);
}

/** Waits until so many requests were made and the job of the last has left work. */
async function untilAsked(work: StartedRun, requests: string[], count: number): Promise<void> {
  await until(`request ${count} to be made and its job to leave work`, async () => {
    // The requests are read first: a job that asked is at work until its call has ended.
    const isMade = requests.length >= count;
    return (
      isMade && [...(await jobsByScope(work)).values()].every((job) => job.status !== 'running')
    );
  });
}

/** Sets how often in a row the worker of the job of the scope died. */
async function setWorkerDeaths({ jobIds }: StartedRun, scope: string, workerDeaths: number) {
  const ofScope = and(inArray(jobs.id, jobIds), eq(jobs.scope, scope));
  await bench.db.update(jobs).set({ workerDeaths }).where(ofScope);
}

/** Moves the clock past the pause of the junior role's hold. */
async function passPause(): Promise<void> {
  const hold = await bench.holdOfField('junior');
  if (!hold?.retryAt || hold.retryAt.getTime() <= bench.clock.now) {
    throw new Error('the junior role has no hold whose time is ahead');
  }
  bench.clock.now = hold.retryAt.getTime() + 1;
}

test.each([0, 2])(
  'a job with %i worker deaths in a row that its service refuses every time while it answers the others is closed at its third failure after such an answer, and the others are done',
  {
    timeout: TEST_TIMEOUT_MS,
  },
  async (workerDeaths) => {
    const { requests, call } = await standIn((scope) => (scope === 'J' ? REFUSED : ANSWERED));
    const work = await startRun(['J', 'K1', 'K2', 'K3']);
    await setWorkerDeaths(work, 'J', workerDeaths);
    const first = startProgram({ call, atOnce: 1 });
    await untilAsked(work, requests, 1);
    const waiting = { status: 'queued', attempts: 0, workerDeaths };
    expect((await jobsByScope(work)).get('J')).toMatchObject(waiting);
    // The clock moves while no loop runs: a pass reads the holds twice, and the look for a job that
    // must run alone and the ordinary claim must both see the pause over.
    await first.stop();
    await passPause();
    const before = startProgram({ call, atOnce: 1 });
    await untilAsked(work, requests, 3);
    // What the next start needs to know is in the database.
    await before.stop();
    const after = startProgram({ call, atOnce: 1 });
    await passPause();
    await untilAsked(work, requests, 5);
    await passPause();
    await untilAsked(work, requests, 7);
    await until('the run to end', async () => (await runState(work.runId)) === 'ended');

    expect(requests).toEqual(['J', 'K1', 'J', 'K2', 'J', 'K3', 'J']);
    const stored = await jobsByScope(work);
    const refused = stored.get('J');
    expect(refused).toMatchObject({
      status: 'failed',
      errorClass: 'transient',
      closedReason: expect.stringContaining(WORDS),
    });
    expect(holdsPieceOf(refused, KEY)).toBe(false);
    for (const scope of ['K1', 'K2', 'K3']) {
      expect(stored.get(scope)).toMatchObject({ status: 'done' });
    }
    const failure = { id: refused?.id, kind: KIND, scope: 'J', code: 'transient' };
    expect(await failuresOf(work)).toEqual([
      { ...failure, isFinal: false },
      { ...failure, isFinal: false },
      { ...failure, isFinal: true },
    ]);
    const [run] = await bench.db
      .select({ report: runs.report })
      .from(runs)
      .where(eq(runs.id, work.runId));
    const reason = refused?.closedReason;
    expect(run?.report).toMatchObject({
      jobs: 4,
      done: 3,
      failed: 1,
      reasons: [{ of: 'failed', errorClass: 'transient', reason, count: 1 }],
    });
    const loopFaults = [first, before, after].flatMap((program) => program.loopFaults);
    expect([...loopFaults, ...bench.faults]).toEqual([]);
  },
);

test('while the service answers nobody its jobs try the role in turn and none of them pays', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  let isServiceUp = false;
  const { requests, call } = await standIn(() => (isServiceUp ? ANSWERED : REFUSED));
  const work = await startRun(['J', 'K1', 'K2']);
  const { loopFaults } = startProgram({ call, atOnce: 1 });
  await untilAsked(work, requests, 1);
  for (let count = 2; count <= 6; count += 1) {
    await passPause();
    await untilAsked(work, requests, count);
  }

  expect(requests).toEqual(['J', 'K1', 'K2', 'J', 'K1', 'K2']);
  for (const job of (await jobsByScope(work)).values()) {
    expect(job).toMatchObject({ status: 'queued', attempts: 0, errorClass: null });
  }
  expect(await failuresOf(work)).toEqual([]);

  isServiceUp = true;
  await passPause();
  await until('every job to be done', async () =>
    [...(await jobsByScope(work)).values()].every(({ status }) => status === 'done'),
  );
  expect(await bench.holdOfField('junior')).toBeNull();
  expect([...loopFaults, ...bench.faults]).toEqual([]);
});

test('a role on trial has one place, and an answer to a call that began before the hold does not end the trial but proves a failure', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  // The answer the last request of each scope waits for.
  const held = new Map<string, PromiseWithResolvers<CallResult>>();
  const letGo = (scope: string, answer: CallResult): void => held.get(scope)?.resolve(answer);
  const { requests, call } = await standIn((scope) => {
    const answer = Promise.withResolvers<CallResult>();
    held.set(scope, answer);
    return answer.promise;
  });
  const work = await startRun(['J', 'K1', 'K2', 'K3']);
  const program = startProgram({ call, atOnce: 2 });
  const jobIs = async (scope: string, status: string): Promise<boolean> =>
    (await jobsByScope(work)).get(scope)?.status === status;
  try {
    await until('the first two requests', () => requests.length === 2);
    expect(requests.toSorted()).toEqual(['J', 'K1']);
    letGo('J', REFUSED);
    await until('the refused job to be handed back', () => jobIs('J', 'queued'));
    letGo('K1', ANSWERED);
    await until('the job that asked beside it to be done', () => jobIs('K1', 'done'));
    const refusedId = (await jobsByScope(work)).get('J')?.id;
    expect(await bench.holdOfField('junior')).toMatchObject({ failedJobIds: [refusedId] });

    await passPause();
    await until('the third request', () => requests.length === 3);
    const readings = program.waitingReadings();
    await until(
      `${MORE_READINGS} more readings that junior waits`,
      () => program.waitingReadings() >= readings + MORE_READINGS,
    );
    expect(requests.at(-1)).toBe('K2');
    // Neither was claimed beside the job that tries the role.
    expect(await attemptsAt(work, 'J')).toBe(1);
    expect(await attemptsAt(work, 'K3')).toBe(0);

    letGo('K2', ANSWERED);
    await until('two more requests', () => requests.length === 5);
    expect(await bench.holdOfField('junior')).toBeNull();
    expect(requests.slice(3).toSorted()).toEqual(['J', 'K3']);
    letGo('J', REFUSED);
    await until('a stored failure', async () => (await failuresOf(work)).length > 0);
    expect(await failuresOf(work)).toEqual([
      { id: refusedId, kind: KIND, scope: 'J', code: 'transient', isFinal: false },
    ]);
    letGo('K3', ANSWERED);
    await until('the last of the others to be done', () => jobIs('K3', 'done'));
  } finally {
    // No request is left for the loop's stop to wait for.
    for (const answer of held.values()) {
      answer.resolve(ANSWERED);
    }
  }
  expect([...program.loopFaults, ...bench.faults]).toEqual([]);
});
