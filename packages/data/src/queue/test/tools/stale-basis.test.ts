import { expect, test } from 'vitest';
import { StaleBasisError } from '../../tools/stale-basis.ts';

test('a stale basis with a blank reason is refused', () => {
  expect(() => new StaleBasisError('  ')).toThrow(TypeError);
});
