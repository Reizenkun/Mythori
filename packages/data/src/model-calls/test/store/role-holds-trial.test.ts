import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { roleHolds } from '../../../database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import {
  extendTrial,
  holdOf,
  placeHold,
  releaseHold,
  returnTrial,
  roleWaits,
  takeTrial,
} from '../../store/role-holds.ts';
import { FIRST_PAUSE_MS } from '../../tools/hold-rule.ts';
import type { Role, RoleHold } from '../../types/role-holds.ts';
import {
  allHolds,
  closeCallsDatabase,
  heldHold,
  openCallsDatabase,
  otherWorkspace,
} from '../calls-database.ts';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

// How long a statement may take to come to wait for a lock, and how often the test looks.
const LOCK_WAIT_SEEN = { timeout: 30 * SECOND_MS, interval: 5 };

/** A moment that many milliseconds after the tests' base, which is no whole second. */
function at(ms: number): Date {
  return new Date(Date.parse('2026-12-01T10:00:00.123Z') + ms);
}

const T = at(0);
/** When the hold the tests begin with is due. */
const DUE = at(10 * SECOND_MS);
/** How long a trial of the tests may last. */
const TRIAL_MS = 360_000;
/** When a trial taken at DUE ends. */
const TRIAL_END = at(10 * SECOND_MS + TRIAL_MS);

type Stored = Omit<RoleHold, keyof Role>;

function stored(fields: Partial<Stored> = {}): Stored {
  const hold = { reason: 'rate_limit', detail: 'a detail', since: T, retryAt: DUE };
  return { ...hold, failedJobIds: [7, 8], ...fields };
}

let db: Database;
let role: Role;
let other: string;

beforeAll(async () => {
  const opened = await openCallsDatabase();
  db = opened.db;
  role = { workspaceId: opened.workspaceId, field: 'middle' };
  other = await otherWorkspace(db, opened.userId);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(roleHolds);
}, TEST_ROWS_TIMEOUT_MS);

/** The same field of the other workspace and another field of this one, both with that time. */
function neighbours(retryAt = DUE): { elsewhere: RoleHold; another: RoleHold } {
  return {
    elsewhere: { ...stored({ retryAt }), workspaceId: other, field: role.field },
    another: { ...stored({ retryAt }), workspaceId: role.workspaceId, field: 'strong' },
  };
}

/** Takes the role's trial at that time; none given is an error. */
async function trialTaken(now: Date): Promise<Date> {
  const trialAt = await takeTrial(db, { ...role, now, forMs: TRIAL_MS });
  if (trialAt === null) {
    throw new Error('the trial of a due hold was not given');
  }
  return trialAt;
}

type Settled = { value: unknown } | { error: unknown };

/** Notes at once how the call ends, both ways: gives undefined while it has not. */
function settledOf(call: Promise<unknown>): () => Settled | undefined {
  let settled: Settled | undefined;
  void call.then(
    (value) => {
      settled = { value };
    },
    (error: unknown) => {
      settled = { error };
    },
  );
  return () => settled;
}

/** Why a test whose second call did not wait for the first proves nothing. */
function endedEarly(settled: Settled): Error {
  const words = 'the second call ended before the first let the row go';
  return 'error' in settled
    ? new Error(words, { cause: settled.error })
    : new Error(`${words}: it gave ${settled.value}`);
}

describe('the trial of a hold', () => {
  test.each<{ case: string; before: Stored; now: Date; forMs: number; after: Partial<Stored> }>([
    {
      case: 'due at that very time: until the trial may last, and the start kept',
      before: stored(),
      now: DUE,
      forMs: TRIAL_MS,
      after: { retryAt: TRIAL_END },
    },
    {
      case: 'due for longer than the longest pause: the hold starts anew',
      before: stored({ since: at(-10 * SECOND_MS), retryAt: T }),
      now: at(15 * MINUTE_MS + 1),
      forMs: TRIAL_MS,
      after: { since: at(15 * MINUTE_MS + 1), retryAt: at(15 * MINUTE_MS + 1 + TRIAL_MS) },
    },
    {
      case: 'with no time to try again: the hold starts anew',
      before: stored({ retryAt: null }),
      now: at(12 * SECOND_MS),
      forMs: TRIAL_MS,
      after: { since: at(12 * SECOND_MS), retryAt: at(12 * SECOND_MS + TRIAL_MS) },
    },
    {
      case: 'for no whole number of milliseconds: rounded up',
      before: stored(),
      now: DUE,
      forMs: 1_500.1,
      after: { retryAt: at(10 * SECOND_MS + 1_501) },
    },
  ])('$case', async ({ before, now, forMs, after }) => {
    await db.insert(roleHolds).values({ ...role, ...before });
    expect(await takeTrial(db, { ...role, now, forMs })).toEqual(after.retryAt);
    expect(await allHolds(db)).toEqual([{ ...role, ...before, ...after }]);
  });

  test('is kept by a call longer than the pause: no other call tries the role, and its answer releases it', async () => {
    const why = { reason: 'timeout', detail: null } as const;
    const hold = { ...role, ...why, now: T, leastPauseMs: FIRST_PAUSE_MS, generation: 0 };
    await placeHold(db, hold);
    const trialAt = await trialTaken(DUE);
    for (const seconds of [20, 40, 70]) {
      const now = at(seconds * SECOND_MS);
      expect(await takeTrial(db, { ...role, now, forMs: TRIAL_MS })).toBeNull();
      expect(await roleWaits(db, role.workspaceId, now)).toMatchObject([
        { field: role.field, isWaiting: true },
      ]);
    }
    expect(await releaseHold(db, { ...role, trialAt })).toBe(true);
    expect(await allHolds(db)).toEqual([]);
  });

  test.each([
    { case: 'a length of 0', now: DUE, forMs: 0 },
    { case: 'a length below 0', now: DUE, forMs: -1 },
    { case: 'a length that is no number', now: DUE, forMs: Number.NaN },
    { case: 'a length without an end', now: DUE, forMs: Number.POSITIVE_INFINITY },
    { case: 'a length past the last date', now: DUE, forMs: 1e16 },
    { case: 'a time that is no valid date', now: new Date(Number.NaN), forMs: TRIAL_MS },
  ])('of $case is refused, and the hold stays', async ({ now, forMs }) => {
    const row = { ...role, ...stored() };
    await db.insert(roleHolds).values(row);
    await expect(takeTrial(db, { ...role, now, forMs })).rejects.toThrow(TypeError);
    expect(await allHolds(db)).toEqual([row]);
  });

  test('that stands for a millisecond more is not given, and the hold stays', async () => {
    const row = { ...role, ...stored() };
    await db.insert(roleHolds).values(row);
    const now = new Date(DUE.getTime() - 1);
    expect(await takeTrial(db, { ...role, now, forMs: TRIAL_MS })).toBeNull();
    expect(await allHolds(db)).toEqual([row]);
  });

  test('of a role with no hold is not given', async () => {
    expect(await takeTrial(db, { ...role, now: T, forMs: TRIAL_MS })).toBeNull();
    expect(await allHolds(db)).toEqual([]);
  });

  test('is given once at one time', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trial = { ...role, now: DUE, forMs: TRIAL_MS };
    expect(await takeTrial(db, trial)).toEqual(TRIAL_END);
    expect(await takeTrial(db, trial)).toBeNull();
  });

  test('is given to one of two calls at once', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trial = { ...role, now: DUE, forMs: TRIAL_MS };
    const taken = await Promise.all([takeTrial(db, trial), takeTrial(db, trial)]);
    expect(taken.filter((time) => time !== null)).toEqual([TRIAL_END]);
  });

  test('is not given to a call that waited for the row while another took it', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const { second } = await db.transaction(async (transaction) => {
      // The first call's trial, written and not committed yet: the second still sees the hold due.
      await transaction.update(roleHolds).set({ retryAt: TRIAL_END });
      // Two open connections are left in the pool, for the second call and for the look at the
      // locks: no opening of one takes from the time the second call waits for the row.
      await Promise.all([db.execute(sql`select 1`), db.execute(sql`select 1`)]);
      const second = takeTrial(db, { ...role, now: DUE, forMs: TRIAL_MS });
      const settledNow = settledOf(second);
      await vi.waitFor(async () => {
        if (settledNow() !== undefined) {
          return;
        }
        const result = await db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_locks where not granted`,
        );
        expect(result.rows[0]?.waiting).toBe(1);
      }, LOCK_WAIT_SEEN);
      const settled = settledNow();
      if (settled !== undefined) {
        throw endedEarly(settled);
      }
      return { second };
    });
    expect(await second).toBeNull();
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: TRIAL_END }) }]);
  });

  test('moves its own hold alone', async () => {
    const { elsewhere, another } = neighbours();
    await db.insert(roleHolds).values([{ ...role, ...stored() }, elsewhere, another]);
    expect(await trialTaken(DUE)).toEqual(TRIAL_END);
    const moved = { ...role, ...stored({ retryAt: TRIAL_END }) };
    expect(await allHolds(db)).toEqual([moved, another, elsewhere]);
  });

  test('gives the very time that is stored, and the hold is released by it', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trialAt = await trialTaken(at(12_345));
    expect((await holdOf(db, role))?.retryAt?.getTime()).toBe(trialAt.getTime());
    expect(await releaseHold(db, { ...role, trialAt })).toBe(true);
    expect(await allHolds(db)).toEqual([]);
  });

  test('changed by its caller while it is taken is the one that was given', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trial = { ...role, now: new Date(DUE), forMs: TRIAL_MS };
    const taken = takeTrial(db, trial);
    trial.now.setTime(0);
    trial.forMs = 1;
    trial.workspaceId = other;
    trial.field = 'strong';
    expect(await taken).toEqual(TRIAL_END);
  });
});

describe('the release of a hold', () => {
  test('by its own trial removes it, and a second one finds nothing', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    expect(await releaseHold(db, { ...role, trialAt: DUE })).toBe(true);
    expect(await allHolds(db)).toEqual([]);
    expect(await releaseHold(db, { ...role, trialAt: DUE })).toBe(false);
  });

  test('by a trial after which another call took the next one leaves it', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trialAt = await trialTaken(DUE);
    const justBefore = new Date(trialAt.getTime() - 1);
    expect(await takeTrial(db, { ...role, now: justBefore, forMs: TRIAL_MS })).toBeNull();
    const nextAt = await trialTaken(trialAt);
    expect(nextAt).toEqual(at(10 * SECOND_MS + 2 * TRIAL_MS));
    expect(await releaseHold(db, { ...role, trialAt })).toBe(false);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: nextAt }) }]);
  });

  test('leaves the holds of other roles that are due at the same time', async () => {
    const { elsewhere, another } = neighbours();
    await db.insert(roleHolds).values([{ ...role, ...stored() }, elsewhere, another]);
    expect(await releaseHold(db, { ...role, trialAt: DUE })).toBe(true);
    expect(await allHolds(db)).toEqual([another, elsewhere]);
  });

  test('changed by its caller while it is made is the one that was given', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const release = { ...role, trialAt: new Date(DUE) };
    const released = releaseHold(db, release);
    release.trialAt.setTime(0);
    release.workspaceId = other;
    release.field = 'strong';
    expect(await released).toBe(true);
  });
});

test('a renewal by a trial after which another call took the next one leaves the hold', async () => {
  await db.insert(roleHolds).values({ ...role, ...stored() });
  const trialAt = await trialTaken(DUE);
  const nextAt = await trialTaken(trialAt);
  const now = new Date(trialAt.getTime() + SECOND_MS);
  const why = { reason: 'timeout', detail: null, generation: 0 } as const;
  const late = { ...role, ...why, now, leastPauseMs: FIRST_PAUSE_MS, trialAt };
  expect(await placeHold(db, late)).toBeNull();
  expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: nextAt }) }]);
});

describe('the return of a trial', () => {
  const BACK = at(70 * SECOND_MS);

  test('makes the hold due at once, and the next call takes its trial', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trialAt = await trialTaken(DUE);
    expect(await returnTrial(db, { ...role, trialAt, now: BACK })).toBe(true);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: BACK }) }]);
    expect(await trialTaken(BACK)).toEqual(at(70 * SECOND_MS + TRIAL_MS));
  });

  test("by a time that is not the hold's leaves it", async () => {
    const row = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values(row);
    const trialAt = new Date(TRIAL_END.getTime() - 1);
    expect(await returnTrial(db, { ...role, trialAt, now: BACK })).toBe(false);
    expect(await allHolds(db)).toEqual([row]);
  });

  test('of a role with no hold finds nothing', async () => {
    expect(await returnTrial(db, { ...role, trialAt: TRIAL_END, now: BACK })).toBe(false);
    expect(await allHolds(db)).toEqual([]);
  });

  test('leaves the holds of other roles with the same time', async () => {
    const { elsewhere, another } = neighbours(TRIAL_END);
    const own = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values([own, elsewhere, another]);
    expect(await returnTrial(db, { ...role, trialAt: TRIAL_END, now: BACK })).toBe(true);
    expect(await allHolds(db)).toEqual([{ ...own, retryAt: BACK }, another, elsewhere]);
  });

  test('changed by its caller while it is made is the one that was given', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored({ retryAt: TRIAL_END }) });
    const back = { ...role, trialAt: new Date(TRIAL_END), now: new Date(BACK) };
    const returned = returnTrial(db, back);
    back.now.setTime(0);
    back.trialAt.setTime(0);
    back.workspaceId = other;
    back.field = 'strong';
    expect(await returned).toBe(true);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: BACK }) }]);
  });
});

describe('a trial moved on', () => {
  const BEAT = at(MINUTE_MS);
  /** When a trial moved on at BEAT ends. */
  const MOVED_END = at(MINUTE_MS + TRIAL_MS);

  test('stands from now for the time given, and the hold is released by its new end alone', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored({ retryAt: TRIAL_END }) });
    const extension = { ...role, trialAt: TRIAL_END, now: BEAT, forMs: TRIAL_MS };
    expect(await extendTrial(db, extension)).toEqual(MOVED_END);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: MOVED_END }) }]);
    expect(await releaseHold(db, { ...role, trialAt: TRIAL_END })).toBe(false);
    expect(await releaseHold(db, { ...role, trialAt: MOVED_END })).toBe(true);
  });

  test("by a time that is not the hold's leaves it", async () => {
    const row = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values(row);
    const trialAt = new Date(TRIAL_END.getTime() - 1);
    const extension = { ...role, trialAt, now: BEAT, forMs: TRIAL_MS };
    expect(await extendTrial(db, extension)).toBeNull();
    expect(await allHolds(db)).toEqual([row]);
  });

  test('of a role with no hold finds nothing', async () => {
    const extension = { ...role, trialAt: TRIAL_END, now: BEAT, forMs: TRIAL_MS };
    expect(await extendTrial(db, extension)).toBeNull();
    expect(await allHolds(db)).toEqual([]);
  });

  test('leaves the holds of other roles with the same time', async () => {
    const { elsewhere, another } = neighbours(TRIAL_END);
    const own = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values([own, elsewhere, another]);
    const extension = { ...role, trialAt: TRIAL_END, now: BEAT, forMs: TRIAL_MS };
    expect(await extendTrial(db, extension)).toEqual(MOVED_END);
    expect(await allHolds(db)).toEqual([{ ...own, retryAt: MOVED_END }, another, elsewhere]);
  });

  test('for a length that makes no time is refused, and the hold stays', async () => {
    const row = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values(row);
    // Past the trial's end: a length of 0 or less that was written would show in the row.
    const now = new Date(TRIAL_END.getTime() + SECOND_MS);
    for (const forMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e16]) {
      const extended = extendTrial(db, { ...role, trialAt: TRIAL_END, now, forMs });
      await expect(extended, `for ${forMs} ms`).rejects.toThrow(TypeError);
      expect(await allHolds(db), `for ${forMs} ms`).toEqual([row]);
    }
  });

  test('changed by its caller while it is made is the one that was given', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored({ retryAt: TRIAL_END }) });
    const times = { trialAt: new Date(TRIAL_END), now: new Date(BEAT) };
    const extension = { ...role, ...times, forMs: TRIAL_MS };
    const extended = extendTrial(db, extension);
    extension.now.setTime(0);
    extension.trialAt.setTime(0);
    extension.forMs = 1;
    extension.workspaceId = other;
    extension.field = 'strong';
    expect(await extended).toEqual(MOVED_END);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: MOVED_END }) }]);
  });

  test('to an end before its own keeps its own: a clock set back takes nothing from it', async () => {
    const row = { ...role, ...stored({ retryAt: TRIAL_END }) };
    await db.insert(roleHolds).values(row);
    const extension = { ...role, trialAt: TRIAL_END, now: T, forMs: SECOND_MS };
    expect(await extendTrial(db, extension)).toEqual(TRIAL_END);
    expect(await allHolds(db)).toEqual([row]);
    expect(await releaseHold(db, { ...role, trialAt: TRIAL_END })).toBe(true);
  });
});

test.each<{ name: string; write: () => Promise<unknown> }>([
  { name: 'a trial', write: () => takeTrial(db, { ...role, now: DUE, forMs: TRIAL_MS }) },
  {
    name: 'a renewal',
    write: () => {
      const why = { reason: 'timeout', detail: null, generation: 0 } as const;
      return placeHold(db, { ...role, ...why, now: DUE, leastPauseMs: 10 * SECOND_MS });
    },
  },
  { name: 'a release', write: () => releaseHold(db, { ...role, trialAt: DUE }) },
  { name: 'a return', write: () => returnTrial(db, { ...role, trialAt: DUE, now: T }) },
  {
    name: 'an extension',
    write: () => extendTrial(db, { ...role, trialAt: DUE, now: DUE, forMs: TRIAL_MS }),
  },
])(
  '$name whose hold another transaction keeps locked gives up by its own limit',
  { timeout: HELD_TEST_TIMEOUT_MS },
  async ({ write }) => {
    const row = { ...role, ...stored() };
    await db.insert(roleHolds).values(row);
    const held = heldHold(db, role);
    try {
      await held.locked;
      await expect(write()).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
    } finally {
      held.release();
      await held.done;
    }
    expect(await allHolds(db)).toEqual([row]);
  },
);
