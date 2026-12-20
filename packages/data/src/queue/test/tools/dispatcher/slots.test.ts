import { expect, test } from 'vitest';
import {
  atOnce,
  createSlots,
  DEFAULT_AT_ONCE,
  MAX_AT_ONCE,
} from '../../../tools/dispatcher/slots.ts';
import { createRegistry } from '../../../tools/registry.ts';
import type { RoleLimits, Slots } from '../../../types/dispatcher.ts';
import type { JobKind } from '../../../types/kinds.ts';
import type { Job } from '../../../types/queue.ts';
import { kindOf, standInClaimed } from './work-bench.ts';

const HERE = '00000000-0000-4000-8000-000000000011';
const THERE = '00000000-0000-4000-8000-000000000012';

// The kinds' work is never called: the places count jobs, they run none.
const neverWorked: JobKind['work'] = () => Promise.reject(new Error('the places run no work'));

// Two kinds of one role, a kind of another, two kinds with no role, one of them named as a role.
const DRAFT = kindOf('draft', neverWorked, { role: 'junior' });
const GLOSS = kindOf('gloss', neverWorked, { role: 'junior' });
const REVIEW = kindOf('review', neverWorked, { role: 'strong' });
const MEASURE = kindOf('measure', neverWorked);
const JUNIOR = kindOf('junior', neverWorked);

const ALL = ['draft', 'gloss', 'review', 'measure', 'junior'];

function slots(): Slots {
  return createSlots(createRegistry([DRAFT, GLOSS, REVIEW, MEASURE, JUNIOR]));
}

/** A claimed job of the kind, in the workspace and the run. */
function jobOf(id: number, kind: JobKind, workspaceId = HERE, runId: number | null = 1): Job {
  return { ...standInClaimed().job, id, kind: kind.name, workspaceId, runId };
}

test('a role makes 2 calls at once when its limit is left out, and 16 at most', () => {
  expect(DEFAULT_AT_ONCE).toBe(2);
  expect(MAX_AT_ONCE).toBe(16);
});

test.each<[unknown, number]>([
  [undefined, 2],
  [Number.NaN, 2],
  ['5', 2],
  ['abc', 2],
  [null, 2],
  [true, 2],
  [{ junior: 5 }, 2],
  [0, 1],
  [1, 1],
  [2.6, 3],
  [16, 16],
  [40, 16],
  [-1, 1],
  [-40, 1],
  [Number.POSITIVE_INFINITY, 16],
])('atOnce(%s) is %i', (limit, expected) => {
  expect(atOnce(limit)).toBe(expected);
});

test('nothing in hand: every registered kind has a place', () => {
  const places = slots();
  expect(places.freeKinds(HERE, {})).toEqual(ALL);
  expect(places.size()).toBe(0);
});

test.each<{ given: string; limit: unknown }>([
  { given: '0', limit: 0 },
  { given: '-3', limit: -3 },
  { given: 'NaN', limit: Number.NaN },
  { given: 'a string', limit: 'abc' },
])('nothing in hand: every registered kind has a place under limits of $given', ({ limit }) => {
  const places = slots();
  const limits = { junior: limit, strong: limit } as RoleLimits;
  expect(places.freeKinds(HERE, limits)).toEqual(ALL);
});

test('nothing in hand: every registered kind has a place when the limits leave its role out', () => {
  expect(slots().freeKinds(HERE, { middle: 3 })).toEqual(ALL);
});

test.each<{ deaths: number; isAlone: boolean }>([
  { deaths: 1, isAlone: false },
  { deaths: 2, isAlone: true },
  { deaths: 3, isAlone: true },
])(
  'a job in hand whose worker died $deaths times must run alone: $isAlone',
  ({ deaths, isAlone }) => {
    const places = slots();
    places.take({ ...jobOf(1, DRAFT), workerDeaths: deaths }, DRAFT);
    places.take(jobOf(2, REVIEW), REVIEW);
    expect(places.hasAlone()).toBe(isAlone);
    places.leave(1);
    expect(places.hasAlone()).toBe(false);
  },
);

test('a job is counted as one that must run alone as it was taken, whatever its object says later', () => {
  const places = slots();
  const job = { ...jobOf(1, DRAFT), workerDeaths: 2 };
  places.take(job, DRAFT);
  job.workerDeaths = 0;
  expect(places.hasAlone()).toBe(true);
});

test('two kinds of one role share its places', () => {
  const places = slots();
  places.take(jobOf(1, DRAFT), DRAFT);
  expect(places.freeKinds(HERE, {})).toEqual(ALL);
  places.take(jobOf(2, GLOSS), GLOSS);
  expect(places.freeKinds(HERE, {})).toEqual(['review', 'measure', 'junior']);
});

test('two roles do not share places', () => {
  const places = slots();
  places.take(jobOf(1, REVIEW), REVIEW);
  places.take(jobOf(2, REVIEW), REVIEW);
  expect(places.freeKinds(HERE, {})).toEqual(['draft', 'gloss', 'measure', 'junior']);
});

test('two workspaces do not share places', () => {
  const places = slots();
  places.take(jobOf(1, DRAFT, THERE), DRAFT);
  places.take(jobOf(2, DRAFT, THERE), DRAFT);
  expect(places.freeKinds(THERE, {})).toEqual(['review', 'measure', 'junior']);
  expect(places.freeKinds(HERE, {})).toEqual(ALL);
});

test('a kind with no role has two places of its own, whatever the limits', () => {
  const places = slots();
  places.take(jobOf(1, MEASURE), MEASURE);
  expect(places.freeKinds(HERE, { junior: 1 })).toEqual([
    'draft',
    'gloss',
    'review',
    'measure',
    'junior',
  ]);
  places.take(jobOf(2, MEASURE), MEASURE);
  expect(places.freeKinds(HERE, { junior: 16 })).toEqual(['draft', 'gloss', 'review', 'junior']);
  // A kind named as a role does not share that role's places.
  places.take(jobOf(3, JUNIOR), JUNIOR);
  places.take(jobOf(4, JUNIOR), JUNIOR);
  expect(places.freeKinds(HERE, {})).toEqual(['draft', 'gloss', 'review']);
});

test.each<[number, number]>([
  [1, 1],
  [3, 3],
  [0, 1],
  [40, 16],
  [Number.NaN, 2],
])('a role limited to %s takes %i places', (limit, taken) => {
  const places = slots();
  for (let id = 1; id < taken; id += 1) {
    places.take(jobOf(id, DRAFT), DRAFT);
    expect(places.freeKinds(HERE, { junior: limit })).toContain('draft');
  }
  places.take(jobOf(taken, GLOSS), GLOSS);
  expect(places.freeKinds(HERE, { junior: limit })).toEqual(['review', 'measure', 'junior']);
});

test('a job that left frees its place', () => {
  const places = slots();
  places.take(jobOf(1, DRAFT), DRAFT);
  places.take(jobOf(2, DRAFT), DRAFT);
  expect(places.freeKinds(HERE, {})).not.toContain('draft');
  places.leave(1);
  expect(places.freeKinds(HERE, {})).toContain('draft');
  expect(places.size()).toBe(1);
  places.leave(1);
  places.leave(99);
  expect(places.size()).toBe(1);
});

test('counts and ids per run', () => {
  const places = slots();
  places.take(jobOf(1, DRAFT, HERE, 7), DRAFT);
  places.take(jobOf(2, REVIEW, HERE, 7), REVIEW);
  places.take(jobOf(3, DRAFT, THERE, 8), DRAFT);
  places.take(jobOf(4, MEASURE, HERE, null), MEASURE);
  expect(places.countOf(7)).toBe(2);
  expect(places.jobsOf(7)).toEqual([1, 2]);
  expect(places.countOf(8)).toBe(1);
  expect(places.jobsOf(8)).toEqual([3]);
  expect(places.countOf(9)).toBe(0);
  expect(places.jobsOf(9)).toEqual([]);
  expect(places.size()).toBe(4);
  places.leave(1);
  expect(places.countOf(7)).toBe(1);
  expect(places.jobsOf(7)).toEqual([2]);
  expect(places.size()).toBe(3);
});

test('a job is counted where it was taken, whatever its objects say later', () => {
  const places = slots();
  const job = jobOf(1, DRAFT, HERE, 7);
  places.take(job, DRAFT);
  places.take(jobOf(2, DRAFT, HERE, 7), DRAFT);
  job.workspaceId = THERE;
  job.runId = 8;
  expect(places.freeKinds(HERE, {})).not.toContain('draft');
  expect(places.freeKinds(THERE, {})).toEqual(ALL);
  expect(places.jobsOf(7)).toEqual([1, 2]);
});
