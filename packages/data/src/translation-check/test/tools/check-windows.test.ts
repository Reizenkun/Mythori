import { describe, expect, test } from 'vitest';
import { CHECK_LINES, evenParts, FIX_LINES, windowSize } from '../../tools/check-windows.ts';

/** The whole numbers from 0, so many of them. */
const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

describe('how a scene is cut into requests', () => {
  test.each([
    [0, 0],
    [1, 1],
    [CHECK_LINES, CHECK_LINES],
    [131, 66],
    [300, 100],
    [12_029, 130],
  ])('a scene of %i lines is checked by %i at a time', (lines, size) => {
    expect(windowSize(lines)).toBe(size);
  });

  test.each([
    [0, []],
    [1, [1]],
    [FIX_LINES, [FIX_LINES]],
    [41, [21, 20]],
    [100, [34, 34, 32]],
  ])('%i lines to write anew go in parts of %j', (count, sizes) => {
    const parts = evenParts(numbers(count), FIX_LINES);
    expect(parts.map((part) => part.length)).toEqual(sizes);
    expect(parts.flat()).toEqual(numbers(count));
  });
});
