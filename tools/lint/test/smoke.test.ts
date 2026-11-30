import { expect, test } from 'vitest';

// The test command fails on a package with no test file, so this one keeps it green.
// It goes when the package has a test of its own.
test('the test runner runs a TypeScript test in this package', () => {
  const sum: number = 1 + 1;
  expect(sum).toBe(2);
});
