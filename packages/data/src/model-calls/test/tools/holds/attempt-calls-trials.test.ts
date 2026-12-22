import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { randomMasterKey } from '../../../../keys/index.ts';
import type {
  Classified,
  ErrorClass,
  StructuredCallResult,
  structuredCall,
} from '../../../../model-layer/index.ts';
import { KEY_MARK } from '../../../../model-layer/index.ts';
import type { Claimed } from '../../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import { placeHold } from '../../../store/role-holds.ts';
import { DETAIL_MAX_CHARACTERS } from '../../../tools/call-row.ts';
import { TRIAL_MS } from '../../../tools/hold-rule.ts';
import { CUT_MARK } from '../../../tools/logged-text.ts';
import type { CallsBench } from '../../../types/calls-bench.ts';
import type { AttemptCalls, RoleCall } from '../../../types/model-calls.ts';
import { closeCallsBench, openCallsBench, CLOCK_START_MS as T } from '../../calls-bench.ts';
import { HELD_TEST_TIMEOUT_MS, heldChoices, waitsOnLock } from '../../calls-database.ts';
import { seen } from '../../seen.ts';

// Which call tries a waiting role, and what becomes of its trial. A stand-in answers in place of
// the call, so no request leaves, and a test decides when each call ends.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

const SECOND_MS = 1_000;
/** How long the calls under way may take to reach the stand-in. */
const STAND_IN_CALLED_LIMIT_MS = 20_000;
/** How long a call may take to come to the reading of its field's model. */
const READING_BEGUN_LIMIT_MS = 20_000;
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;

/** How much of the key stands before the cut of a long text: over the shortest piece taken out. */
const KEY_HEAD_CHARACTERS = 12;

const RAW = 'No JSON here, only words.';
const DETAIL = 'why it failed';
const TRANSIENT = { kind: 'waits', reason: 'transient' };
const OK = { kind: 'ok' };

type Request = RoleCall<typeof translationChunkOutput>;
type CallOptions = Parameters<typeof structuredCall>[0];
type CallResult = StructuredCallResult<unknown>;

let bench: CallsBench;
let claimed: Claimed;

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  bench.clock.now = T;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
  await bench.choose('strong', await bench.aServiceAt(ADDRESS, KEY), 'model-a');
}, CLEARING_LIMIT_MS);

afterEach(() => {
  vi.useRealTimers();
  expect(bench.faults.splice(0)).toEqual([]);
});

/** The point of the test's attempt over a stand-in that answers as given, and the calls it got. */
function standIn(answer: () => CallResult | Promise<CallResult> = read): {
  asked: CallOptions[];
  point: AttemptCalls;
} {
  const asked: CallOptions[] = [];
  const call = async (options: CallOptions): Promise<CallResult> => {
    asked.push(options);
    return answer();
  };
  return { asked, point: bench.calls(call as typeof structuredCall).ofAttempt(claimed) };
}

async function calledTimes(asked: CallOptions[], times: number): Promise<void> {
  await seen(() => expect(asked).toHaveLength(times), STAND_IN_CALLED_LIMIT_MS);
}

function read(): CallResult {
  return { kind: 'ok', data: { items: [{ n: 1, text: 'first' }] }, usage: { ms: 1 } };
}

function failed(
  errorClass: ErrorClass,
  {
    raw,
    errorBody,
    ...classified
  }: { raw?: string; errorBody?: string } & Partial<Classified> = {},
): CallResult {
  return {
    kind: 'failed',
    classified: { errorClass, detail: DETAIL, ...classified },
    usage: { ms: 1 },
    raw,
    errorBody,
  };
}

function aRequest(fields: Partial<Request> = {}): Request {
  return {
    field: 'strong',
    system: 'Translate each line.',
    user: '1. one',
    schema: translationChunkOutput,
    ...fields,
  };
}

function at(ms: number): Date {
  return new Date(T + ms);
}

/** A hold of the role written ten seconds before T by a call of long ago: due at T. */
async function dueHold(): Promise<void> {
  const role = { workspaceId: bench.workspaceId, field: 'strong' } as const;
  const why = { reason: 'transient', detail: DETAIL, leastPauseMs: 10 * SECOND_MS } as const;
  const now = at(-10 * SECOND_MS);
  const placed = await placeHold(bench.db, { ...role, ...why, now, generation: 0 });
  expect(placed).toMatchObject({ retryAt: at(0) });
}

describe('two calls of one role', { timeout: TEST_TIMEOUT_MS }, () => {
  test('that fail together write one hold and tell it once', async () => {
    const together = Promise.withResolvers<CallResult>();
    const { asked, point } = standIn(() => together.promise);
    const pending = Promise.all([point.call(aRequest()), point.call(aRequest())]);
    await calledTimes(asked, 2);
    together.resolve(failed('transient'));
    expect(await pending).toEqual([TRANSIENT, TRANSIENT]);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(10 * SECOND_MS) });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }]);
  });

  test('whose hold is due: one tries the role, the other waits', async () => {
    await dueHold();
    const trial = Promise.withResolvers<CallResult>();
    // A second call that reached the stand-in would be answered at once, and end the race as ok.
    const { asked, point } = standIn(() => (asked.length === 1 ? trial.promise : read()));
    const pending = [point.call(aRequest()), point.call(aRequest())];
    await calledTimes(asked, 1);
    expect(await Promise.race(pending)).toEqual(TRANSIENT);
    trial.resolve(read());
    const kinds = (await Promise.all(pending)).map((result) => result.kind);
    expect(kinds.sort()).toEqual(['ok', 'waits']);
    expect(asked).toHaveLength(1);
  });

  test('one after the end of the other: only the later trial releases the hold', async () => {
    // The clock goes past the first trial's end: a beat that came then, on a machine that stalls,
    // would move that end on before the second call takes its trial.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await dueHold();
    const first = Promise.withResolvers<CallResult>();
    const second = Promise.withResolvers<CallResult>();
    const answers = [first.promise, second.promise];
    const { asked, point } = standIn(() => answers.shift() ?? read());
    const firstCall = point.call(aRequest());
    await calledTimes(asked, 1);
    bench.clock.now = T + TRIAL_MS;
    const secondCall = point.call(aRequest());
    await calledTimes(asked, 2);
    first.resolve(read());
    expect(await firstCall).toMatchObject(OK);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(2 * TRIAL_MS) });
    expect(bench.events).toEqual([]);
    second.resolve(read());
    expect(await secondCall).toMatchObject(OK);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.released' }]);
  });

  test('one begun before the hold the other wrote: its answer does not release it', async () => {
    const first = Promise.withResolvers<CallResult>();
    const answers = [first.promise, failed('transient')];
    const { asked, point } = standIn(() => answers.shift() ?? read());
    const firstCall = point.call(aRequest());
    await calledTimes(asked, 1);
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    first.resolve(read());
    expect(await firstCall).toMatchObject(OK);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(10 * SECOND_MS) });
    expect(bench.events).toMatchObject([{ type: 'role.hold' }]);
  });
});

describe('a hold', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each([
    { name: 'no model', reason: 'no_model', isChosen: false },
    { name: 'a key that cannot be read', reason: 'key_unreadable', isChosen: true },
  ])('that is due is written anew by a call that finds $name', async ({ reason, isChosen }) => {
    await dueHold();
    await bench.clearChoices();
    if (isChosen) {
      const sealed = await bench.aServiceAt(ADDRESS, KEY, randomMasterKey());
      await bench.choose('strong', sealed, 'model-a');
    }
    const { asked, point } = standIn();
    bench.clock.now = T + SECOND_MS;
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason });
    expect(asked).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason,
      since: at(SECOND_MS),
      retryAt: at(11 * SECOND_MS),
    });
    expect(bench.events).toMatchObject([{ type: 'role.hold', payload: { reason } }]);
  });

  test('that stands makes no call wait that was stopped while it read the hold', async () => {
    await dueHold();
    const before = await bench.holdOfField('strong');
    bench.clock.now = T - SECOND_MS;
    const { asked, point } = standIn();
    const stop = new AbortController();
    const pending = point.call(aRequest({ signal: stop.signal }));
    stop.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(asked).toEqual([]);
    expect(await bench.holdOfField('strong')).toEqual(before);
    expect(bench.events).toEqual([]);
  });

  test.each([
    { asks: 'a minute', retryAfterMs: 60_000, pauseMs: 60_000 },
    { asks: 'a part of a millisecond', retryAfterMs: 12_345.6, pauseMs: 12_346 },
  ])('lasts as long as the service asks: $asks', async ({ retryAfterMs, pauseMs }) => {
    const answers = [failed('rate_limit', { retryAfterMs })];
    const { asked, point } = standIn(() => answers.shift() ?? read());
    expect(await point.call(aRequest())).toEqual({ kind: 'waits', reason: 'rate_limit' });
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(pauseMs) });
    bench.clock.now = T + pauseMs;
    expect(await point.call(aRequest())).toMatchObject(OK);
    expect(asked).toHaveLength(2);
    expect(await bench.holdOfField('strong')).toBeNull();
  });

  test('is of the field the call was made for, though its request changed meanwhile', async () => {
    const answer = Promise.withResolvers<CallResult>();
    const { asked, point } = standIn(() => answer.promise);
    const request = aRequest();
    const pending = point.call(request);
    await calledTimes(asked, 1);
    request.field = 'junior';
    answer.resolve(failed('transient'));
    expect(await pending).toEqual(TRANSIENT);
    expect(await bench.holdOfField('strong')).toMatchObject({ reason: 'transient' });
    expect(await bench.holdOfField('junior')).toBeNull();
    expect(bench.events).toMatchObject([{ payload: { field: 'strong' } }]);
  });

  test("holds the failure's detail and the service's words without the key", async () => {
    const texts = { detail: `detail: ${KEY}`, errorBody: `body: ${KEY}` };
    const { point } = standIn(() => failed('transient', texts));
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    const hold = await bench.holdOfField('strong');
    expect(hold?.detail).toBe(`detail: ${KEY_MARK}\nbody: ${KEY_MARK}`);
    expect(holdsPieceOf(hold, KEY)).toBe(false);
  });

  test('holds no piece of the key when the cut of the words falls inside it', async () => {
    const cutAt = DETAIL_MAX_CHARACTERS - CUT_MARK.length;
    const padding = 'a'.repeat(cutAt - KEY_HEAD_CHARACTERS - `${DETAIL}\n`.length);
    const errorBody = `${padding}${KEY}${'a'.repeat(100)}`;
    const { point } = standIn(() => failed('transient', { errorBody }));
    expect(await point.call(aRequest())).toEqual(TRANSIENT);
    const hold = await bench.holdOfField('strong');
    expect(hold?.detail).toBe(`${DETAIL}\n${padding}${KEY_MARK}${CUT_MARK}`);
    expect(holdsPieceOf(hold, KEY)).toBe(false);
  });
});

describe('a trial', { timeout: TEST_TIMEOUT_MS }, () => {
  test('its caller stopped is given back, and the next call tries the role', async () => {
    await dueHold();
    const stop = new AbortController();
    const stopped = (): CallResult => {
      stop.abort();
      bench.clock.now = T + 5 * SECOND_MS;
      return failed('transient');
    };
    const { asked, point } = standIn(() => (asked.length === 1 ? stopped() : read()));
    expect(await point.call(aRequest({ signal: stop.signal }))).toEqual({ kind: 'aborted' });
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      retryAt: at(5 * SECOND_MS),
    });
    expect(bench.events).toEqual([]);
    expect(await point.call(aRequest())).toMatchObject(OK);
    expect(asked).toHaveLength(2);
  });

  test('is not taken by a call stopped before it began', async () => {
    await dueHold();
    const before = await bench.holdOfField('strong');
    bench.clock.now = T + SECOND_MS;
    const { asked, point } = standIn();
    const signal = AbortSignal.abort();
    expect(await point.call(aRequest({ signal }))).toEqual({ kind: 'aborted' });
    expect(asked).toEqual([]);
    expect(await bench.holdOfField('strong')).toEqual(before);
    expect(await bench.rowsOf(claimed.attemptId)).toEqual([]);
  });

  test('of a call stopped while it reads the hold is given back', async () => {
    await dueHold();
    bench.clock.now = T + SECOND_MS;
    const { asked, point } = standIn();
    const stop = new AbortController();
    const pending = point.call(aRequest({ signal: stop.signal }));
    stop.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(asked).toEqual([]);
    expect(await bench.holdOfField('strong')).toMatchObject({ retryAt: at(SECOND_MS) });
    expect(bench.events).toEqual([]);
  });

  test.each([
    { name: 'its model', isChosen: true },
    { name: 'that it has no model', isChosen: false },
  ])(
    'of a call stopped while it reads $name is given back',
    {
      timeout: HELD_TEST_TIMEOUT_MS,
    },
    async ({ isChosen }) => {
      await dueHold();
      if (!isChosen) {
        await bench.clearChoices();
      }
      bench.clock.now = T + SECOND_MS;
      const { asked, point } = standIn();
      const stop = new AbortController();
      const reading = heldChoices(bench.db);
      let pending: ReturnType<typeof point.call> | undefined;
      try {
        await reading.locked;
        pending = point.call(aRequest({ signal: stop.signal }));
        await waitsOnLock(bench.db, 'select ', READING_BEGUN_LIMIT_MS);
        stop.abort();
      } finally {
        reading.release();
        await reading.done;
      }
      expect(await pending).toEqual({ kind: 'aborted' });
      expect(asked).toEqual([]);
      expect(await bench.holdOfField('strong')).toMatchObject({
        reason: 'transient',
        retryAt: at(SECOND_MS),
      });
      expect(bench.events).toEqual([]);
    },
  );

  test('whose answer cannot be used releases the hold, though its caller stopped', async () => {
    await dueHold();
    const stop = new AbortController();
    const { point } = standIn(() => {
      stop.abort();
      return failed('invalid_json', { raw: RAW });
    });
    expect(await point.call(aRequest({ signal: stop.signal }))).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'invalid_json' },
    });
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.released' }]);
  });

  test('whose lines could not be read releases the hold before the error is thrown', async () => {
    await dueHold();
    const { point } = standIn(() => failed('invalid_json', { raw: RAW }));
    const error = new Error('the reader broke');
    const readLines = (): never => {
      throw error;
    };
    await expect(point.call(aRequest({ readLines }))).rejects.toBe(error);
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([{ outcome: 'invalid_json' }]);
    expect(await bench.holdOfField('strong')).toBeNull();
    expect(bench.events).toMatchObject([{ type: 'role.released' }]);
  });

  test('is given back when the call itself throws', async () => {
    await dueHold();
    const error = new Error('the call broke');
    const { point } = standIn(() => {
      bench.clock.now = T + 5 * SECOND_MS;
      throw error;
    });
    await expect(point.call(aRequest())).rejects.toBe(error);
    expect(await bench.holdOfField('strong')).toMatchObject({
      reason: 'transient',
      retryAt: at(5 * SECOND_MS),
    });
    expect(bench.events).toEqual([]);
  });
});
