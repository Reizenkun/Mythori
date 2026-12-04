import { describe, expect, test } from 'vitest';
import { causeOf } from '../../tools/cause.ts';

describe('causeOf', () => {
  test('tells the code of a failed call of the file system', () => {
    const error = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    expect(causeOf(error)).toBe('EPERM');
  });

  test('tells the message of an error with no code', () => {
    expect(causeOf(new Error('the disk went away'))).toBe('the disk went away');
  });

  test('tells a thrown value that is no error as text', () => {
    expect(causeOf('broken')).toBe('broken');
  });
});
