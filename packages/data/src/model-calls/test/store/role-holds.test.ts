import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { roleHolds } from '../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS, TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { holdOf, placeHold, roleWaits } from '../../store/role-holds.ts';
import { CUT_MARK } from '../../tools/logged-text.ts';
import type { NewHold, Role, RoleHold } from '../../types/role-holds.ts';
import {
  allHolds,
  closeCallsDatabase,
  openCallsDatabase,
  otherWorkspace,
} from '../calls-database.ts';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

/** A moment that many milliseconds after the tests' base, which is no whole second. */
function at(ms: number): Date {
  return new Date(Date.parse('2026-12-01T10:00:00.123Z') + ms);
}

const T = at(0);

type Stored = Omit<RoleHold, keyof Role>;
type Written = Omit<NewHold, keyof Role>;

/** A hold as an earlier call left it, due ten seconds after the base. */
function stored(fields: Partial<Stored> = {}): Stored {
  const hold = { reason: 'transient', detail: 'the old detail', since: T };
  return { ...hold, retryAt: at(10 * SECOND_MS), failedJobIds: [], ...fields };
}

/** What a call that failed for the same reason writes. */
function written(fields: Partial<Written> = {}): Written {
  const least = { now: T, leastPauseMs: 10 * SECOND_MS, generation: 0 };
  return { reason: 'transient', detail: 'the new detail', ...least, ...fields };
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

describe('a hold placed where the role has none', () => {
  test.each<{ case: string; call: Written; after: Stored }>([
    {
      case: 'starts now and waits the least pause',
      call: written(),
      after: stored({ detail: 'the new detail', retryAt: at(10 * SECOND_MS) }),
    },
    {
      case: 'waits the time the service named',
      call: written({ leastPauseMs: 60 * SECOND_MS }),
      after: stored({ detail: 'the new detail', retryAt: at(60 * SECOND_MS) }),
    },
    {
      case: 'keeps that there is no detail',
      call: written({ reason: 'no_model', detail: null }),
      after: stored({ reason: 'no_model', detail: null }),
    },
  ])('$case', async ({ call, after }) => {
    const row = { ...role, ...after };
    expect(await placeHold(db, { ...role, ...call })).toEqual(row);
    expect(await allHolds(db)).toEqual([row]);
  });
});

describe('a hold placed where the role has one', () => {
  const DETAIL = 'the new detail';

  test.each<{ case: string; before: Stored; call: Written; after: Stored }>([
    {
      case: 'due at that very time: renewed',
      before: stored(),
      call: written({ now: at(10 * SECOND_MS) }),
      after: stored({ detail: DETAIL, retryAt: at(20 * SECOND_MS) }),
    },
    {
      case: 'due, of the same reason: its start kept, and it waits as long as it has lasted',
      before: stored(),
      call: written({ now: at(12 * SECOND_MS) }),
      after: stored({ detail: DETAIL, retryAt: at(24 * SECOND_MS) }),
    },
    {
      case: 'shorter than the least pause of now: the least pause',
      before: stored(),
      call: written({ now: at(12 * SECOND_MS), leastPauseMs: 60 * SECOND_MS }),
      after: stored({ detail: DETAIL, retryAt: at(72 * SECOND_MS) }),
    },
    {
      case: 'older than the longest pause: the longest pause',
      before: stored({ retryAt: at(20 * MINUTE_MS - SECOND_MS) }),
      call: written({ now: at(20 * MINUTE_MS) }),
      after: stored({ detail: DETAIL, retryAt: at(35 * MINUTE_MS) }),
    },
    {
      case: 'due, of another reason: starts anew',
      before: stored({ reason: 'rate_limit' }),
      call: written({ now: at(12 * SECOND_MS) }),
      after: stored({ detail: DETAIL, since: at(12 * SECOND_MS), retryAt: at(22 * SECOND_MS) }),
    },
    {
      case: 'due for longer than the longest pause: starts anew',
      before: stored({ since: at(-10 * SECOND_MS), retryAt: T }),
      call: written({ now: at(15 * MINUTE_MS + 1) }),
      after: stored({
        detail: DETAIL,
        since: at(15 * MINUTE_MS + 1),
        retryAt: at(15 * MINUTE_MS + 1 + 10 * SECOND_MS),
      }),
    },
    {
      case: 'due for the longest pause exactly: its start kept',
      before: stored({ since: at(-10 * SECOND_MS), retryAt: T }),
      call: written({ now: at(15 * MINUTE_MS) }),
      after: stored({
        detail: DETAIL,
        since: at(-10 * SECOND_MS),
        retryAt: at(30 * MINUTE_MS),
      }),
    },
    {
      case: 'with no time to try again: starts anew',
      before: stored({ retryAt: null }),
      call: written({ now: at(12 * SECOND_MS) }),
      after: stored({ detail: DETAIL, since: at(12 * SECOND_MS), retryAt: at(22 * SECOND_MS) }),
    },
    {
      case: 'whose start is later than now: its start kept, and the least pause',
      before: stored({ since: at(60 * MINUTE_MS), retryAt: at(-SECOND_MS) }),
      call: written(),
      after: stored({
        detail: DETAIL,
        since: at(60 * MINUTE_MS),
        retryAt: at(10 * SECOND_MS),
      }),
    },
    {
      case: "standing by the call's own trial, of the same reason: renewed all the same",
      before: stored({ retryAt: at(40 * SECOND_MS) }),
      call: written({ now: at(25 * SECOND_MS), trialAt: at(40 * SECOND_MS) }),
      after: stored({ detail: DETAIL, retryAt: at(50 * SECOND_MS) }),
    },
    {
      case: "standing by the call's own trial, of another reason: starts anew",
      before: stored({ reason: 'rate_limit', retryAt: at(40 * SECOND_MS) }),
      call: written({ now: at(25 * SECOND_MS), trialAt: at(40 * SECOND_MS) }),
      after: stored({ detail: DETAIL, since: at(25 * SECOND_MS), retryAt: at(35 * SECOND_MS) }),
    },
  ])('$case', async ({ before, call, after }) => {
    await db.insert(roleHolds).values({ ...role, ...before });
    const row = { ...role, ...after };
    expect(await placeHold(db, { ...role, ...call })).toEqual(row);
    expect(await allHolds(db)).toEqual([row]);
  });

  test.each<{ case: string; before: Stored; call: Written }>([
    {
      case: 'that stands',
      before: stored(),
      call: written({ now: at(5 * SECOND_MS) }),
    },
    {
      case: "that stands by a trial that is not the call's",
      before: stored({ retryAt: at(40 * SECOND_MS) }),
      call: written({ now: at(25 * SECOND_MS), trialAt: at(41 * SECOND_MS) }),
    },
  ])('$case is left as it was', async ({ before, call }) => {
    const row = { ...role, ...before };
    await db.insert(roleHolds).values(row);
    expect(await placeHold(db, { ...role, ...call })).toBeNull();
    expect(await allHolds(db)).toEqual([row]);
  });

  test('is renewed alone: the same field elsewhere and another field here stay', async () => {
    const elsewhere = { ...stored(), workspaceId: other, field: role.field };
    const another = { ...stored(), workspaceId: role.workspaceId, field: 'strong' as const };
    await db.insert(roleHolds).values([{ ...role, ...stored() }, elsewhere, another]);
    const renewed = await placeHold(db, { ...role, ...written({ now: at(10 * SECOND_MS) }) });
    expect(renewed).toMatchObject({ retryAt: at(20 * SECOND_MS) });
    expect(await allHolds(db)).toEqual([renewed, another, elsewhere]);
  });
});

describe('the jobs whose calls failed while the hold stands', () => {
  // Past what an integer column holds.
  const FAR_JOB = 3_000_000_000;

  test.each<{ case: string; before: number[] | null; jobId?: number; after: number[] }>([
    { case: 'of a new hold: the job', before: null, jobId: 7, after: [7] },
    { case: 'of a new hold of no job: none', before: null, after: [] },
    {
      case: 'of a due hold written over by another job: both, the new one last',
      before: [7],
      jobId: FAR_JOB,
      after: [7, FAR_JOB],
    },
    {
      case: 'of a due hold written over by a listed job: that job alone',
      before: [7, 8],
      jobId: 7,
      after: [7],
    },
    { case: 'of a due hold written over for no job: none', before: [7, 8], after: [] },
  ])('$case', async ({ before, jobId, after }) => {
    if (before !== null) {
      await db.insert(roleHolds).values({ ...role, ...stored({ failedJobIds: before }) });
    }
    const call = written({ now: at(10 * SECOND_MS), jobId });
    expect(await placeHold(db, { ...role, ...call })).toMatchObject({ failedJobIds: after });
    expect(await allHolds(db)).toMatchObject([{ failedJobIds: after }]);
  });

  test('of a hold that stands and is left: the job is added once, and nothing else changes', async () => {
    const standing = stored({ failedJobIds: [7] });
    const elsewhere = { ...standing, workspaceId: other, field: role.field };
    const another = { ...standing, workspaceId: role.workspaceId, field: 'strong' as const };
    await db.insert(roleHolds).values([{ ...role, ...standing }, elsewhere, another]);
    const call = written({ reason: 'timeout', now: at(5 * SECOND_MS), jobId: 8 });
    const listed = { ...role, ...standing, failedJobIds: [7, 8] };
    expect(await placeHold(db, { ...role, ...call })).toBeNull();
    expect(await allHolds(db)).toEqual([listed, another, elsewhere]);
    expect(await placeHold(db, { ...role, ...call })).toBeNull();
    expect(await allHolds(db)).toEqual([listed, another, elsewhere]);
  });
});

describe.each([
  { way: 'a new hold', before: null, now: T },
  { way: 'a renewal', before: stored(), now: at(10 * SECOND_MS) },
])('the detail of $way', ({ before, now }) => {
  test.each([
    {
      case: 'with a null character holds the replacement character in its place',
      detail: 'before\u0000after',
      kept: 'before\uFFFDafter',
    },
    {
      case: 'a character too long is cut, with the mark at its end',
      detail: 'x'.repeat(2_001),
      kept: `${'x'.repeat(2_000 - CUT_MARK.length)}${CUT_MARK}`,
    },
    { case: 'that is not there stays so', detail: null, kept: null },
  ])('$case', async ({ detail, kept }) => {
    if (before !== null) {
      await db.insert(roleHolds).values({ ...role, ...before });
    }
    const placed = await placeHold(db, { ...role, ...written({ detail, now }) });
    expect(placed).toMatchObject({ detail: kept });
    expect(await allHolds(db)).toEqual([placed]);
  });
});

test('a hold changed by its caller while it is written is stored as it was given', async () => {
  await db.insert(roleHolds).values({ ...role, ...stored({ retryAt: at(40 * SECOND_MS) }) });
  const call = written({ now: at(25 * SECOND_MS), trialAt: at(40 * SECOND_MS), jobId: 7 });
  const hold: NewHold = { ...role, ...call };
  const placed = placeHold(db, hold);
  hold.now.setTime(0);
  hold.trialAt?.setTime(0);
  hold.workspaceId = other;
  hold.field = 'strong';
  hold.reason = 'timeout';
  hold.detail = null;
  hold.leastPauseMs = 1;
  hold.generation = 1;
  hold.jobId = 8;
  const after = { detail: 'the new detail', retryAt: at(50 * SECOND_MS), failedJobIds: [7] };
  const row = { ...role, ...stored(after) };
  expect(await placed).toEqual(row);
  expect(await allHolds(db)).toEqual([row]);
});

describe('the hold of a role', () => {
  test('is its row', async () => {
    const row = { ...role, ...stored() };
    await db.insert(roleHolds).values(row);
    expect(await holdOf(db, role)).toEqual(row);
  });

  test('is null when the role has none, though the field has one in another workspace', async () => {
    expect(await holdOf(db, role)).toBeNull();
    await db.insert(roleHolds).values({ ...stored(), workspaceId: other, field: role.field });
    expect(await holdOf(db, role)).toBeNull();
  });
});

describe('the holds of the roles as the loop needs them', () => {
  test.each([
    { case: 'a millisecond ahead', retryAt: at(1), isWaiting: true },
    { case: 'now', retryAt: T, isWaiting: false },
    { case: 'a millisecond ago', retryAt: at(-1), isWaiting: false },
    { case: 'not set', retryAt: null, isWaiting: false },
  ])('with a time to try again $case: waiting is $isWaiting', async ({ retryAt, isWaiting }) => {
    const failedJobIds = [8, 3_000_000_000];
    await db.insert(roleHolds).values({ ...role, ...stored({ retryAt, failedJobIds }) });
    expect(await roleWaits(db, role.workspaceId, T)).toEqual([
      { field: 'middle', isWaiting, failedJobIds },
    ]);
  });

  test('are of the one workspace, by field', async () => {
    const { workspaceId } = role;
    await db.insert(roleHolds).values([
      { ...stored(), workspaceId, field: 'strong' },
      { ...stored(), workspaceId: other, field: 'middle' },
      { ...stored(), workspaceId, field: 'junior' },
    ]);
    expect(await roleWaits(db, workspaceId, T)).toMatchObject([
      { field: 'junior' },
      { field: 'strong' },
    ]);
  });

  test('are read at the time as it was given, though the caller changes it', async () => {
    await db.insert(roleHolds).values({ ...role, ...stored() });
    const now = at(0);
    const waiting = roleWaits(db, role.workspaceId, now);
    now.setTime(at(MINUTE_MS).getTime());
    expect(await waiting).toMatchObject([{ field: 'middle', isWaiting: true }]);
  });
});
