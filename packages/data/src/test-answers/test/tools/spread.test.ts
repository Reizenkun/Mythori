import { describe, expect, test } from 'vitest';
import { percentile, spread } from '../../tools/spread.ts';

describe('the percentile of the times', () => {
  test('is nothing for no time', () => {
    expect(percentile([], 0.5)).toBeUndefined();
  });

  test.each([0.05, 0.5, 0.95, 1])('is the one time there is, at the share %s', (share) => {
    expect(percentile([7], share)).toBe(7);
  });

  test('at a half is the middle time of an odd count, whatever their order', () => {
    expect(percentile([30, 9, 100], 0.5)).toBe(30);
  });

  test('at a half is the lower of the two middle times of an even count', () => {
    expect(percentile([40, 10, 30, 20], 0.5)).toBe(20);
  });

  test('at 0.95 leaves one time of twenty above it', () => {
    const times = Array.from({ length: 20 }, (_each, index) => 20 - index);
    expect(percentile(times, 0.95)).toBe(19);
  });

  test('leaves the times as they were given', () => {
    const times = [3, 1, 2];
    percentile(times, 0.5);
    expect(times).toEqual([3, 1, 2]);
  });
});

describe('the spread of the times', () => {
  test('says that there is none', () => {
    expect(spread([])).toBe('median n/a, 95th percentile n/a, maximum n/a');
  });

  test('names the median, the 95th percentile and the maximum', () => {
    expect(spread([3, 1.25, 2])).toBe('median 2.0 ms, 95th percentile 3.0 ms, maximum 3.0 ms');
  });
});
