import { expect, test } from 'vitest';
import { joinedDetail } from '../../tools/failure-text/index.ts';

test.each([
  { parts: ['timeout', 'no answer'], detail: 'timeout: no answer' },
  { parts: ['timeout', null], detail: 'timeout' },
  { parts: [' \n', 'no answer'], detail: 'no answer' },
  { parts: ['timeout', 'one\n  two'], detail: 'timeout: one\n  two' },
  { parts: [null, ''], detail: null },
  { parts: [], detail: null },
])('$parts give $detail', ({ parts, detail }) => {
  expect(joinedDetail(...parts)).toBe(detail);
});
