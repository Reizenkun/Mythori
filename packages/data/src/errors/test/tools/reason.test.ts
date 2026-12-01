import { describe, expect, test } from 'vitest';
import { reasonOf } from '../../tools/reason.ts';

describe('reasonOf', () => {
  test('an error gives its message', () => {
    expect(reasonOf(new Error('the disk is full'))).toBe('the disk is full');
  });

  test('a thrown value that is not an error gives its text', () => {
    const values: unknown[] = ['a string', 42, null, undefined, { key: 'value' }];
    for (const value of values) {
      expect(reasonOf(value)).toBe(String(value));
    }
  });

  test('an aggregate with an empty message gives its inner messages', () => {
    const error = new AggregateError([new Error('first'), new Error('second')], '');
    expect(reasonOf(error)).toBe('first; second');
  });

  test('an aggregate with a message of its own gives that message', () => {
    const error = new AggregateError([new Error('first')], 'all failed');
    expect(reasonOf(error)).toBe('all failed');
  });

  test('an aggregate inside another, both with empty messages, is read through', () => {
    const inner = new AggregateError([new Error('second'), new Error('third')], '');
    const error = new AggregateError([new Error('first'), inner], '');
    expect(reasonOf(error)).toBe('first; second; third');
  });

  test('an aggregate with an empty message gives the text of values that are not errors', () => {
    const error = new AggregateError(['a string', 42, null], '');
    expect(reasonOf(error)).toBe('a string; 42; null');
  });
});
