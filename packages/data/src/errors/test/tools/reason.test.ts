import { describe, expect, test } from 'vitest';
import { reasonOf, UNREADABLE_REASON } from '../../tools/reason.ts';

/** Far above the few milliseconds the reading takes, so a loaded machine does not fail it. */
const READING_LIMIT_MS = 1000;

/** An aggregate with an empty message that holds itself as each of its inner reasons. */
function holdingItself(times: number): AggregateError {
  const error = new AggregateError([], '');
  error.errors = Array.from({ length: times }, () => error);
  return error;
}

/** The reason put inside the given number of aggregates with empty messages. */
function nested(levels: number, reason: unknown): unknown {
  let value = reason;
  for (let level = 0; level < levels; level += 1) {
    value = new AggregateError([value], '');
  }
  return value;
}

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

  test('a bigint, a boolean, a symbol and a function give their text', () => {
    const values: unknown[] = [10n, false, Symbol('a symbol'), function work() {}];
    for (const value of values) {
      expect(reasonOf(value)).toBe(String(value));
    }
  });

  test('a value whose text cannot be read gives the stand-in', () => {
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    const values: unknown[] = [
      Object.create(null),
      {
        toString() {
          throw new Error('no text');
        },
      },
      { toString: () => ({}), valueOf: () => ({}) },
      revocable.proxy,
    ];
    for (const value of values) {
      expect(reasonOf(value)).toBe(UNREADABLE_REASON);
    }
  });

  test('an error whose message cannot be read gives the stand-in', () => {
    const error = new Error('hidden');
    Object.defineProperty(error, 'message', {
      get() {
        throw new Error('no message');
      },
    });
    expect(reasonOf(error)).toBe(UNREADABLE_REASON);
  });

  test('an error whose message is not a string gives the text of its message', () => {
    const error = new Error('replaced');
    Object.defineProperty(error, 'message', { value: 42 });
    expect(reasonOf(error)).toBe('42');
  });

  test('an aggregate whose inner reasons are not a list gives the stand-in', () => {
    const error = new AggregateError([], '');
    Object.defineProperty(error, 'errors', { value: 7 });
    expect(reasonOf(error)).toBe(UNREADABLE_REASON);
  });

  test('an aggregate that holds itself gives a text', () => {
    expect(reasonOf(holdingItself(1))).toBe(UNREADABLE_REASON);
  });

  test('an aggregate that holds itself a hundred times gives a text cut at a hundred parts', () => {
    const error = holdingItself(100);
    const started = performance.now();
    const reason = reasonOf(error);
    expect(performance.now() - started).toBeLessThan(READING_LIMIT_MS);
    expect(reason.endsWith('; and more')).toBe(true);
    const parts = reason.split('; ').slice(0, -1);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.length).toBeLessThanOrEqual(100);
  });

  test('an aggregate of an error and an unreadable value gives both', () => {
    const error = new AggregateError([new Error('first'), Object.create(null)], '');
    expect(reasonOf(error)).toBe(`first; ${UNREADABLE_REASON}`);
  });

  test('a reason eight aggregates deep is read, one nine deep is not', () => {
    expect(reasonOf(nested(8, new Error('deep')))).toBe('deep');
    expect(reasonOf(nested(9, new Error('deep')))).toBe(UNREADABLE_REASON);
  });

  test('a hundred inner reasons are read, the rest are left out', () => {
    const messages = Array.from({ length: 101 }, (_, index) => `reason ${index}`);
    const first = messages.slice(0, 100);
    const all = new AggregateError(
      first.map((message) => new Error(message)),
      '',
    );
    expect(reasonOf(all)).toBe(first.join('; '));
    const more = new AggregateError(
      messages.map((message) => new Error(message)),
      '',
    );
    expect(reasonOf(more)).toBe(`${first.join('; ')}; and more`);
  });
});
