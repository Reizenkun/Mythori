import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { roleHolds } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { holdOf, placeHold, releaseHold, takeTrial } from '../../store/role-holds.ts';
import type { Role, RoleHold } from '../../types/role-holds.ts';
import {
  allHolds,
  closeCallsDatabase,
  HELD_TEST_TIMEOUT_MS,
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

type Stored = Omit<RoleHold, keyof Role>;

function stored(fields: Partial<Stored> = {}): Stored {
  return { reason: 'rate_limit', detail: 'a detail', since: T, retryAt: DUE, ...fields };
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
});

/** The same field of the other workspace and another field of this one, both due. */
function neighbours(): { elsewhere: RoleHold; another: RoleHold } {
  return {
    elsewhere: { ...stored(), workspaceId: other, field: role.field },
    another: { ...stored(), workspaceId: role.workspaceId, field: 'strong' },
  };
}

describe('the trial of a hold', () => {
  test.each<{ case: string; before: Stored; now: Date; after: Partial<Stored> }>([
    {
      case: 'due at that very time: taken, and the next is as far as the hold is old',
      before: stored(),
      now: DUE,
      after: { retryAt: at(20 * SECOND_MS) },
    },
    {
      case: 'due for a while: the time it was due counts in its age',
      before: stored(),
      now: at(12 * SECOND_MS),
      after: { retryAt: at(24 * SECOND_MS) },
    },
    {
      case: 'older than the longest pause: the next is the longest pause away',
      before: stored({ retryAt: at(20 * MINUTE_MS - SECOND_MS) }),
      now: at(20 * MINUTE_MS),
      after: { retryAt: at(35 * MINUTE_MS) },
    },
    {
      case: 'due for longer than the longest pause: the hold starts anew',
      before: stored({ since: at(-10 * SECOND_MS), retryAt: T }),
      now: at(15 * MINUTE_MS + 1),
      after: {
        since: at(15 * MINUTE_MS + 1),
        retryAt: at(15 * MINUTE_MS + 1 + 10 * SECOND_MS),
      },
    },
    {
      case: 'with no time to try again: the hold starts anew',
      before: stored({ retryAt: null }),
      now: at(12 * SECOND_MS),
      after: { since: at(12 * SECOND_MS), retryAt: at(22 * SECOND_MS) },
    },
  ])('$case', async ({ before, now, after }) => {
    await db.insert(roleHolds).values({ ...role, ...before });
    expect(await takeTrial(db, { ...role, now })).toEqual(after.retryAt);
    expect(await allHolds(db)).toEqual([{ ...role, ...before, ...after }]);
  });

  test('that stands for a millisecond more is not given, and the hold stays', async () => {
    const row = { ...role, ...stored() };
    await db.insert(roleHolds).values(row);
    const now = new Date(DUE.getTime() - 1);
    expect(await takeTrial(db, { ...role, now })).toBeNull();
    expect(await allHolds(db)).toEqual([row]);
  });

  test('of a role with no hold is not given', async () => {
    expect(await takeTrial(db, { ...role, now: T })).toBeNull();
    expect(await allHolds(db)).toEqual([]);
  });

  test('is given once at one time', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    expect(await takeTrial(db, { ...role, now: DUE })).toEqual(at(20 * SECOND_MS));
    expect(await takeTrial(db, { ...role, now: DUE })).toBeNull();
  });

  test('is given to one of two calls at once', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trial = { ...role, now: DUE };
    const taken = await Promise.all([takeTrial(db, trial), takeTrial(db, trial)]);
    expect(taken.filter((time) => time !== null)).toEqual([at(20 * SECOND_MS)]);
  });

  test('is not given to a call that waited for the row while another took it', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const next = at(20 * SECOND_MS);
    const { second } = await db.transaction(async (transaction) => {
      // The first call's trial, written and not committed yet: the second still sees the hold due.
      await transaction.update(roleHolds).set({ retryAt: next });
      const second = takeTrial(db, { ...role, now: DUE });
      await vi.waitFor(async () => {
        const result = await db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_locks where not granted`,
        );
        expect(result.rows[0]?.waiting).toBe(1);
      }, LOCK_WAIT_SEEN);
      return { second };
    });
    expect(await second).toBeNull();
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: next }) }]);
  });

  test('moves its own hold alone', async () => {
    const { elsewhere, another } = neighbours();
    await db.insert(roleHolds).values([{ ...role, ...stored() }, elsewhere, another]);
    expect(await takeTrial(db, { ...role, now: DUE })).toEqual(at(20 * SECOND_MS));
    const moved = { ...role, ...stored({ retryAt: at(20 * SECOND_MS) }) };
    expect(await allHolds(db)).toEqual([moved, another, elsewhere]);
  });

  test('gives the very time that is stored, and the hold is released by it', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    // An age that is no whole second.
    const trialAt = await takeTrial(db, { ...role, now: at(12_345) });
    if (trialAt === null) {
      throw new Error('the trial of a due hold was not given');
    }
    expect((await holdOf(db, role))?.retryAt?.getTime()).toBe(trialAt.getTime());
    expect(await releaseHold(db, { ...role, trialAt })).toBe(true);
    expect(await allHolds(db)).toEqual([]);
  });

  test('changed by its caller while it is taken is the one that was given', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const trial = { ...role, now: new Date(DUE) };
    const taken = takeTrial(db, trial);
    trial.now.setTime(0);
    trial.workspaceId = other;
    trial.field = 'strong';
    expect(await taken).toEqual(at(20 * SECOND_MS));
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
    const trialAt = at(20 * SECOND_MS);
    expect(await takeTrial(db, { ...role, now: DUE })).toEqual(trialAt);
    expect(await takeTrial(db, { ...role, now: trialAt })).toEqual(at(40 * SECOND_MS));
    expect(await releaseHold(db, { ...role, trialAt })).toBe(false);
    expect(await allHolds(db)).toEqual([{ ...role, ...stored({ retryAt: at(40 * SECOND_MS) }) }]);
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

test.each<{ name: string; write: () => Promise<unknown> }>([
  { name: 'a trial', write: () => takeTrial(db, { ...role, now: DUE }) },
  {
    name: 'a renewal',
    write: () => {
      const why = { reason: 'timeout', detail: null } as const;
      return placeHold(db, { ...role, ...why, now: DUE, leastPauseMs: 10 * SECOND_MS });
    },
  },
  { name: 'a release', write: () => releaseHold(db, { ...role, trialAt: DUE }) },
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
