import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { randomMasterKey } from '../../../../keys/index.ts';
import { setChoice } from '../../../../model-choices/index.ts';
import type { StructuredCallResult, structuredCall } from '../../../../model-layer/index.ts';
import { resetGates } from '../../../../model-layer/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import type { ServiceStub, StubChatAnswer, StubRequest } from '../../../../test-service/index.ts';
import { startServiceStub } from '../../../../test-service/index.ts';
import { placeHold, roleWaits } from '../../../store/role-holds.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../../types/model-calls.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';
import { BOTH_WAITS_HOLD_MS, BOTH_WAITS_TEST_TIMEOUT_MS, heldHold } from '../../calls-database.ts';
import { seen } from '../../seen.ts';

// The waits of a role whose service is asked over real HTTP: the stub answers as a test orders,
// the clock moves only when a test moves it, and the hold is read back from the database.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';

const SECOND_MS = 1_000;
// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const PATIENT_CALL_LIMIT_MS = 30 * SECOND_MS;
const SILENT_LIMIT_MS = 300;
const TEST_TIMEOUT_MS = 60_000;

const GOOD_DATA = { items: [{ n: 1, text: '字 жзи αβγ' }] };
const GOOD: StubChatAnswer = { kind: 'text', content: JSON.stringify(GOOD_DATA) };
const PROSE: StubChatAnswer = { kind: 'text', content: '文 клм, δεζ. 字 αβγ, жзи.' };
const WORDS = 'The workers are resting.';
const UNAVAILABLE: StubChatAnswer = { kind: 'error', status: 503, message: WORDS };
const SENTINEL = 'The service refuses this request:';

const TRANSIENT = { kind: 'waits', reason: 'transient' };

let bench: CallsBench;
let jobId: number;
let attemptId: string;
let point: AttemptCalls;
const started: ServiceStub[] = [];

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(resetGates);

beforeEach(async () => {
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  const claimed = await bench.claimNew();
  jobId = claimed.job.id;
  attemptId = claimed.attemptId;
  point = bench.calls().ofAttempt(claimed);
}, TEST_ROWS_TIMEOUT_MS);

afterEach(async () => {
  await Promise.all(started.splice(0).map((stub) => stub.close()));
});

afterEach(() => {
  vi.useRealTimers();
  expect(bench.faults.splice(0)).toEqual([]);
});

/** A service that answers each chat request so, chosen for the field. */
async function serviceOf(
  chat: (request: StubRequest) => StubChatAnswer,
  field: ModelField = 'strong',
): Promise<ServiceStub> {
  const stub = await startServiceStub({ apiKey: KEY, models: [{ id: MODEL_ID }], chat });
  started.push(stub);
  await bench.choose(field, await bench.aServiceAt(stub.baseUrl, KEY), MODEL_ID);
  return stub;
}

/**
 * A service of the role `strong` whose first call, made at T, failed: the role waits. The next
 * call gets the answer given here.
 */
async function waitingService(next: StubChatAnswer): Promise<ServiceStub> {
  const answers = [UNAVAILABLE];
  const stub = await serviceOf(() => answers.shift() ?? next);
  expect(await point.call(aRequest())).toEqual(TRANSIENT);
  return stub;
}

function aRequest(
  fields: Partial<RoleCall<typeof translationChunkOutput>> = {},
): RoleCall<typeof translationChunkOutput> {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. αβγ жзи 字',
    schema: translationChunkOutput,
    timeoutMs: PATIENT_CALL_LIMIT_MS,
    ...fields,
  };
}

function at(ms: number): Date {
  return new Date(T + ms);
}

async function waitingFields(): Promise<ModelField[]> {
  const waits = await roleWaits(bench.db, bench.workspaceId, new Date(bench.clock.now));
  return waits.filter((wait) => wait.isWaiting).map((wait) => wait.field);
}

describe('a role whose service failed', { timeout: TEST_TIMEOUT_MS }, () => {
  test("waits: the hold keeps the reason and the service's words, and the screen is told", async () => {
    await waitingService(GOOD);
    expect(await bench.holdOfField('strong')).toEqual({
      workspaceId: bench.workspaceId,
      field: 'strong',
      reason: 'transient',
      detail: expect.stringMatching(new RegExp(`^HTTP 503\\n.*${WORDS}`)),
      since: at(0),
      retryAt: at(10 * SECOND_MS),
      failedJobIds: [jobId],
    });
    expect(bench.events).toEqual([
      {
        workspaceId: bench.workspaceId,
        channel: 'work',
        type: 'role.hold',
        payload: { field: 'strong', reason: 'transient' },
      },
    ]);
    expect(await bench.rowsOf(attemptId)).toMatchObject([
      { outcome: 'transient', response: expect.stringContaining(WORDS) },
    ]);
    expect(await waitingFields()).toEqual(['strong']);
  });

  test('is not called again while its hold stands', async () => {
    const stub = await waitingService(GOOD);
    bench.clock.now = T + 5 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    expect(stub.requests).toHaveLength(1);
    expect(await bench.rowsOf(attemptId)).toHaveLength(1);
    expect(bench.events).toHaveLength(1);
  });

  test("is tried again at the hold's time, and an answer releases it", async () => {
    const stub = await waitingService(GOOD);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual({
      kind: 'ok',
      data: GOOD_DATA,
      isRepaired: false,
    });
    expect(stub.requests).toHaveLength(2);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([
      { type: 'role.hold' },
      { type: 'role.released', payload: { field: 'strong' } },
    ]);
    expect(await waitingFields()).toEqual([]);
  });

  test('waits on when the trial fails too, for as long as the trouble has lasted', async () => {
    await waitingService(UNAVAILABLE);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      since: at(0),
      retryAt: at(20 * SECOND_MS),
    });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }, { type: 'role.hold' }]);
  });

  test('is released by an answer that cannot be used: the service answers again', async () => {
    await waitingService(PROSE);
    bench.clock.now = T + 10 * SECOND_MS;
    expect(await point.call(aRequest())).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
    });
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.hold' }, { type: 'role.released' }]);
  });

  test('leaves the other roles to be called', async () => {
    await waitingService(GOOD);
    const junior = await serviceOf(() => GOOD, 'junior');
    expect(await point.call(aRequest({ field: 'junior' }))).toMatchObject({ kind: 'ok' });
    expect(junior.requests).toHaveLength(1);
    expect(await waitingFields()).toEqual(['strong']);
  });
});

describe('what makes a role wait', { timeout: TEST_TIMEOUT_MS }, () => {
  test('a key the service refuses', async () => {
    await serviceOf(() => ({ kind: 'error', status: 401, message: WORDS }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'fatal_config' });
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'fatal_config' });
  });

  test('a refusal that repeats the key, which stays out of the hold and the log', async () => {
    const stub = await serviceOf((request) => ({
      kind: 'error',
      status: 400,
      message: `${SENTINEL} ${request.authorization}`,
    }));
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'fatal_config' });
    expect(stub.requests.map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
    const hold = await bench.holdOfField('strong');
    const [row] = await bench.rowsOf(attemptId);
    expect(hold?.detail).toContain(SENTINEL);
    expect(row?.errorDetail).toContain(SENTINEL);
    expect(row?.response).toContain(SENTINEL);
    expect(holdsPieceOf(hold, KEY)).toBe(false);
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  // The call ends by its own limit whether or not the request has reached the stub, so nothing
  // here waits for the stub's record of it.
  test('a service that does not answer in time', async () => {
    await serviceOf(() => ({ kind: 'silent' }));
    const { signal } = new AbortController();
    const request = aRequest({ timeoutMs: SILENT_LIMIT_MS, signal });
    expect(await point.call(request)).toEqual({ kind: 'waits', reason: 'timeout' });
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'timeout' });
  });

  test('no model chosen', async () => {
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'no_model' });
    expect(await bench.rowsOf(attemptId)).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'no_model',
      detail: null,
      since: at(0),
      retryAt: at(10 * SECOND_MS),
      // The cause is the field's: no job's call failed.
      failedJobIds: [],
    });
    expect(bench.events).toMatchObject([
      { type: 'role.hold', payload: { field: 'strong', reason: 'no_model' } },
    ]);
  });

  test('a key that cannot be read', async () => {
    const stub = await serviceOf(() => GOOD);
    const sealed = await bench.aServiceAt(stub.baseUrl, KEY, randomMasterKey());
    await bench.choose('strong', sealed, MODEL_ID);
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'key_unreadable' });
    expect(stub.requests).toEqual([]);
    expect(await bench.rowsOf(attemptId)).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'key_unreadable',
      detail: 'not_authentic',
      failedJobIds: [],
    });
  });
});

// The rows below ask no service: a stand-in takes the place of the request, and each call waits
// there until the test answers it.

/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';
/** How long a call may take to reach the stand-in. */
const STAND_IN_CALLED_LIMIT_MS = 20_000;
const NOT_HELD = 'the hold of strong could not be written: ';
const NOT_GIVEN_BACK = 'the trial of strong could not be given back: ';

type CallResult = StructuredCallResult<unknown>;

const READ: CallResult = { kind: 'ok', data: GOOD_DATA, usage: { ms: 1 } };
/** A failure of the service, whose words repeat its key. */
const REFUSED = {
  kind: 'failed',
  classified: { errorClass: 'transient', detail: 'HTTP 503' },
  errorBody: `${SENTINEL} ${KEY}. ${WORDS}`,
  usage: { ms: 1 },
} as const satisfies CallResult;

/** Two jobs with a point each, the refused one and another, whose calls wait in one stand-in. */
async function twoJobs() {
  const serviceId = await bench.aServiceAt(ADDRESS, KEY);
  await bench.choose('strong', serviceId, MODEL_ID);
  const asked: PromiseWithResolvers<CallResult>[] = [];
  const standIn = (): Promise<CallResult> => {
    const answer = Promise.withResolvers<CallResult>();
    asked.push(answer);
    return answer.promise;
  };
  const calls = bench.calls(standIn as unknown as typeof structuredCall);
  const refused = await bench.claimNew();
  const another = await bench.claimNew();
  /** Begins a call and waits until it is in the stand-in. */
  const begun = async (by: AttemptCalls, signal?: AbortSignal) => {
    const index = asked.length;
    const result = by.call(aRequest({ signal }));
    const waiting = await seen(() => {
      const answer = asked[index];
      if (answer === undefined) {
        throw new Error(`${asked.length} calls reached the stand-in, and none is number ${index}`);
      }
      return answer;
    }, STAND_IN_CALLED_LIMIT_MS);
    return { result, answer: waiting.resolve };
  };
  return {
    serviceId,
    refused: calls.ofAttempt(refused),
    refusedId: refused.job.id,
    another: calls.ofAttempt(another),
    anotherId: another.job.id,
    begun,
    /** What a call gives that is answered so as soon as it is in the stand-in. */
    ended: async (by: AttemptCalls, answer: CallResult) => {
      const call = await begun(by);
      call.answer(answer);
      return await call.result;
    },
  };
}

type TwoJobs = Awaited<ReturnType<typeof twoJobs>>;

/** Moves the clock to the time the role's hold names. */
async function passPause(): Promise<void> {
  const hold = await bench.holdOfField('strong');
  if (!hold?.retryAt) {
    throw new Error('the role has no hold with a time to try again');
  }
  bench.clock.now = hold.retryAt.getTime();
}

/** The one job's call fails, and once the pause is over the other's is answered: no hold is left. */
async function refusedThenAnswered({ refused, another, ended }: TwoJobs): Promise<void> {
  expect(await ended(refused, REFUSED)).toEqual(TRANSIENT);
  await passPause();
  expect(await ended(another, READ)).toMatchObject({ kind: 'ok' });
  expect(await bench.holdOfField('strong')).toBeNull();
}

describe('a job whose call the service fails again', { timeout: TEST_TIMEOUT_MS }, () => {
  test('after it answered another job: the failure is its own, told in the words of the hold', async () => {
    const work = await twoJobs();
    await refusedThenAnswered(work);
    const result = await work.ended(work.refused, REFUSED);
    const hold = await bench.holdOfField('strong');
    expect(hold).toMatchObject({ reason: 'transient', failedJobIds: [work.refusedId] });
    const { classified } = REFUSED;
    expect(result).toStrictEqual({ kind: 'failed', classified, reason: hold?.detail });
    expect(hold?.detail).toContain(WORDS);
    expect(holdsPieceOf(hold?.detail, KEY)).toBe(false);
    expect(bench.events.map((event) => event.type)).toEqual([
      'role.hold',
      'role.released',
      'role.hold',
    ]);
    expect(work.refused.usage()).toMatchObject({ calls: 2 });
  });

  test('while it answers nobody: the job waits, and the hold lists the jobs whose calls failed', async () => {
    const work = await twoJobs();
    expect(await work.ended(work.refused, REFUSED)).toEqual(TRANSIENT);
    await passPause();
    expect(await work.ended(work.another, REFUSED)).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toMatchObject({
      failedJobIds: [work.refusedId, work.anotherId],
    });
    await passPause();
    expect(await work.ended(work.refused, REFUSED)).toEqual(TRANSIENT);
    // A job already listed failed by the hold's trial: the list begins anew, with itself alone.
    expect(await bench.holdOfField('strong')).toMatchObject({ failedJobIds: [work.refusedId] });
  });

  test('after it answered another job, with a hold that cannot be written: the job waits', {
    // Past the ways of the three calls to the stand-in too.
    timeout: BOTH_WAITS_TEST_TIMEOUT_MS + 3 * STAND_IN_CALLED_LIMIT_MS,
  }, async () => {
    // A beat that came while the row is locked, on a machine that stalls, would add a fault.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const work = await twoJobs();
    await refusedThenAnswered(work);
    const role = { workspaceId: bench.workspaceId, field: 'strong' } as const;
    const why = { reason: 'transient', detail: null, leastPauseMs: 10 * SECOND_MS } as const;
    const now = new Date(bench.clock.now - 10 * SECOND_MS);
    await placeHold(bench.db, { ...role, ...why, now, generation: 0 });
    const call = await work.begun(work.refused);
    const held = heldHold(bench.db, role, { heldAfterWaitMs: BOTH_WAITS_HOLD_MS });
    try {
      await held.locked;
      call.answer(REFUSED);
      expect(await call.result).toEqual(TRANSIENT);
    } finally {
      held.release();
      await held.done;
    }
    // The return of the trial comes after the hold that was not written, and meets the same lock.
    expect(bench.faults.splice(0).map((fault) => fault.message)).toEqual([
      expect.stringMatching(new RegExp(`^${NOT_HELD}`)),
      expect.stringMatching(new RegExp(`^${NOT_GIVEN_BACK}`)),
    ]);
  });

  test('is judged by what the service did under the settings of the call', async () => {
    const work = await twoJobs();
    await refusedThenAnswered(work);
    const call = await work.begun(work.refused);
    const choice = { serviceId: work.serviceId, modelId: 'model-b', params: {} };
    const saved = await setChoice(bench.db, bench.workspaceId, 'strong', choice);
    expect(saved).toMatchObject({ kind: 'set' });
    call.answer(REFUSED);
    // Proven under the old settings, which are gone by the time the hold is written.
    expect(await call.result).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toBeNull();
    // The service answers under the new ones: the job's earlier failures are not of them.
    expect(await work.ended(work.another, READ)).toMatchObject({ kind: 'ok' });
    expect(await work.ended(work.refused, REFUSED)).toEqual(TRANSIENT);
    await passPause();
    expect(await work.ended(work.another, READ)).toMatchObject({ kind: 'ok' });
    const classified = { errorClass: 'transient', detail: ' ' } as const;
    const wordless: CallResult = { kind: 'failed', classified, usage: { ms: 1 } };
    // With no words there is no reason to tell.
    expect(await work.ended(work.refused, wordless)).toStrictEqual({ kind: 'failed', classified });
  });

  test('once its caller has stopped it: the call is aborted, and no hold is written', async () => {
    const work = await twoJobs();
    await refusedThenAnswered(work);
    const stop = new AbortController();
    const call = await work.begun(work.refused, stop.signal);
    stop.abort();
    const { classified, usage } = REFUSED;
    call.answer({ kind: 'failed', classified, usage });
    expect(await call.result).toEqual({ kind: 'aborted' });
    expect(await bench.holdOfField('strong')).toBeNull();
  });

  test('with a log that cannot be read: the job waits, its hold is written and the fault told', async () => {
    const work = await twoJobs();
    await refusedThenAnswered(work);
    const call = await work.begun(work.refused);
    // The call's row is written all the same: its reference follows the table to its new name.
    await bench.db.execute(sql`alter table job_attempts rename to job_attempts_away`);
    try {
      call.answer(REFUSED);
      expect(await call.result).toEqual(TRANSIENT);
    } finally {
      await bench.db.execute(sql`alter table job_attempts_away rename to job_attempts`);
    }
    expect(await bench.holdOfField('strong')).toMatchObject({ failedJobIds: [work.refusedId] });
    const told = bench.faults.splice(0);
    const words = `the proof of the failure of job ${work.refusedId} on strong could not be read: `;
    expect(told.map((fault) => fault.message)).toEqual([
      expect.stringMatching(new RegExp(`^${words}`)),
    ]);
    expect(told[0]?.cause).toBeInstanceOf(Error);
  });
});
