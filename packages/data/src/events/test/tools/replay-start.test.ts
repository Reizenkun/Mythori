import { describe, expect, test } from 'vitest';
import {
  lostToPrune,
  readLastEventId,
  replayStart,
  staleReason,
} from '../../tools/replay-start.ts';

const KEPT = { oldest: 5, newest: 10 };

// A header this long must not cost a pattern that backtracks over it.
const LONG_HEADER_MS = 50;

describe('readLastEventId', () => {
  test.each([
    { name: 'absent', header: null, read: 'absent' },
    { name: 'empty', header: '', read: 'unreadable' },
    { name: 'zero', header: '0', read: 0 },
    { name: 'a number', header: '7', read: 7 },
    { name: 'leading zeros', header: '007', read: 7 },
    { name: '15 digits', header: '123456789012345', read: 123456789012345 },
    { name: '16 digits', header: '1234567890123456', read: 'unreadable' },
    { name: 'a leading space', header: ' 7', read: 'unreadable' },
    { name: 'a trailing space', header: '7 ', read: 'unreadable' },
    { name: 'a plus sign', header: '+7', read: 'unreadable' },
    { name: 'a minus sign', header: '-1', read: 'unreadable' },
    { name: 'a fraction', header: '1.5', read: 'unreadable' },
    { name: 'an exponent', header: '1e3', read: 'unreadable' },
    { name: 'hexadecimal', header: '0x10', read: 'unreadable' },
    { name: 'two numbers', header: '3, 4', read: 'unreadable' },
    { name: 'letters', header: 'abc', read: 'unreadable' },
    { name: 'a digit of another script', header: '٧', read: 'unreadable' },
    { name: 'a trailing newline', header: '7\n', read: 'unreadable' },
    { name: 'NaN', header: 'NaN', read: 'unreadable' },
    { name: 'Infinity', header: 'Infinity', read: 'unreadable' },
  ])('reads $name as $read', ({ header, read }) => {
    expect(readLastEventId(header)).toBe(read);
  });

  test('answers a header of 200,000 digits at once', () => {
    const header = '1'.repeat(200_000);
    const startedAt = performance.now();
    const read = readLastEventId(header);
    const elapsedMs = performance.now() - startedAt;
    expect(read).toBe('unreadable');
    expect(elapsedMs).toBeLessThan(LONG_HEADER_MS);
  });
});

describe('staleReason', () => {
  test.each([
    { name: 'zero on an empty table', lastId: 0, bounds: null, reason: null },
    { name: 'an id on an empty table', lastId: 1, bounds: null, reason: 'unknown' },
    { name: 'the newest id', lastId: 10, bounds: KEPT, reason: null },
    { name: 'an id above the newest', lastId: 11, bounds: KEPT, reason: 'unknown' },
    { name: 'the id just before the oldest', lastId: 4, bounds: KEPT, reason: null },
    { name: 'an id further below the oldest', lastId: 3, bounds: KEPT, reason: 'expired' },
  ])('gives $reason for $name', ({ lastId, bounds, reason }) => {
    expect(staleReason(lastId, bounds)).toBe(reason);
  });
});

describe('lostToPrune', () => {
  test.each([
    { name: 'the bounds did not change', start: 3, after: KEPT, isLost: false },
    {
      name: 'the oldest moved up to just after the start',
      start: 6,
      after: { oldest: 7, newest: 12 },
      isLost: false,
    },
    {
      name: 'the oldest moved but stays below the start',
      start: 8,
      after: { oldest: 7, newest: 12 },
      isLost: false,
    },
    {
      name: 'the oldest moved past the start',
      start: 5,
      after: { oldest: 8, newest: 12 },
      isLost: true,
    },
    { name: 'the table emptied with rows after the start', start: 7, after: null, isLost: true },
    {
      name: 'the table emptied with no row after the start',
      start: 10,
      after: null,
      isLost: false,
    },
  ])('is $isLost when $name', ({ start, after, isLost }) => {
    expect(lostToPrune(start, KEPT, after)).toBe(isLost);
  });

  test('is false when the table was empty at the start, whatever it holds after', () => {
    expect(lostToPrune(0, null, { oldest: 1000, newest: 1001 })).toBe(false);
    expect(lostToPrune(0, null, null)).toBe(false);
  });
});

describe('replayStart', () => {
  test.each([
    { name: 'no header on an empty table', header: null, bounds: null, after: 0, reset: null },
    { name: 'no header on a filled table', header: null, bounds: KEPT, after: 10, reset: null },
    { name: 'an id that is kept', header: '7', bounds: KEPT, after: 7, reset: null },
    { name: 'an id below what is kept', header: '3', bounds: KEPT, after: 10, reset: 'expired' },
    { name: 'an id above the newest', header: '11', bounds: KEPT, after: 10, reset: 'unknown' },
    { name: 'an id on an empty table', header: '7', bounds: null, after: 0, reset: 'unknown' },
    { name: 'zero on an empty table', header: '0', bounds: null, after: 0, reset: null },
    { name: 'an unreadable header', header: 'abc', bounds: KEPT, after: 10, reset: 'unreadable' },
  ])('starts after $after with reset $reset for $name', ({ header, bounds, after, reset }) => {
    expect(replayStart(header, bounds)).toEqual({ after, reset });
  });
});
