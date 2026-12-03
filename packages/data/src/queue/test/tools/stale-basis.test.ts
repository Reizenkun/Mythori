import { expect, test } from 'vitest';
import { SPLIT_REASON } from '../../tools/split-reason.ts';
import { StaleBasisError } from '../../tools/stale-basis.ts';

test('a stale basis with a blank reason is refused', () => {
  expect(() => new StaleBasisError('  ')).toThrow(TypeError);
});

test('a stale basis whose reason holds a null character is refused', () => {
  expect(() => new StaleBasisError('a\u0000b')).toThrow(TypeError);
});

test('a stale basis whose reason is the one of a split is refused', () => {
  expect(() => new StaleBasisError(SPLIT_REASON)).toThrow(TypeError);
});
