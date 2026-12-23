import { MISSED_AT_LIMIT } from '@mythori/shared/contract/projects-api.ts';
import { expect, test } from 'vitest';
import {
  checkpointOf,
  NO_PROGRESS,
  progressAfter,
  progressOf,
} from '../../tools/scene-progress.ts';
import type { AskedLine } from '../../types/translation.ts';

function missedLine(position: number): AskedLine {
  const expected = { seq: null, sourceRevision: 1 };
  return { n: 1, lineId: `line-${position}`, position, expected };
}

test('counts every missed line and lists the first of them by the numbers a page shows', () => {
  const first = { next: 40, written: 3, kept: 1, missed: [missedLine(7), missedLine(4)] };
  const second = {
    next: 80,
    written: 2,
    kept: 0,
    missed: Array.from({ length: MISSED_AT_LIMIT }, (_, index) => missedLine(40 + index)),
  };
  const progress = progressAfter(progressAfter(NO_PROGRESS, first), second);
  expect(progress).toMatchObject({ next: 80, written: 5, kept: 1, missed: MISSED_AT_LIMIT + 2 });
  expect(progress.missedAt).toHaveLength(MISSED_AT_LIMIT);
  expect(progress.missedAt.slice(0, 4)).toEqual([5, 8, 41, 42]);
});

test.each([
  ['with missed lines', { next: 40, written: 38, kept: 0, missed: 2, missedAt: [1, 40] }],
  ['with none', { ...NO_PROGRESS }],
])('reads back from the checkpoint the progress written there: %s', (_, progress) => {
  expect(progressOf(checkpointOf(progress))).toEqual(progress);
});

test('a job without a checkpoint has no progress', () => {
  expect(progressOf(null)).toBeNull();
});
