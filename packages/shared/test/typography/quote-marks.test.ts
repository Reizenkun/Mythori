import { expect, test } from 'vitest';
import { OPEN_CLOSE, pairMarksAfter } from '../../src/typography/quote-marks.ts';

test('a mark that closes what the parts before left open has its partner, and the rest is told', () => {
  const after = pairMarksAfter('и не возвращайся“»', OPEN_CLOSE, ['„']);
  expect([...after.paired]).toEqual([16]);
  expect([...after.closing]).toEqual([17]);
  expect(after.leftOpen).toEqual([]);
});

test('what stays open is told from the outermost, that of the parts before first', () => {
  const after = pairMarksAfter('он сказал: „Уходи', OPEN_CLOSE, ['«']);
  expect(after.leftOpen).toEqual(['«', '„']);
  expect([...after.opening]).toEqual([11]);
  expect(pairMarksAfter('нет», «да', OPEN_CLOSE, ['「', '«']).leftOpen).toEqual(['「', '«']);
});
