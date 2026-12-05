import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, test } from 'vitest';
import { reasonOf, UNREADABLE_REASON } from '../../tools/reason.ts';

/** Far above the few milliseconds the reading takes, so a loaded machine does not fail it. */
const READING_LIMIT_MS = 1000;
/**
 * Far above the few milliseconds a hundred messages of ten million characters take when each is
 * cut before they are joined; joined whole, they would be a text of a billion characters.
 */
const HUGE_READING_LIMIT_MS = 2000;
const HUGE_MESSAGE_LENGTH = 10_000_000;
/** The longest reason, and the mark that ends a cut one. */
const REASON_LIMIT = 2000;
const CUT_MARK = '... (cut)';
const NO_MESSAGE = 'an error with no message';
const THROWN_OBJECT = 'a thrown object';
const THROWN_FUNCTION = 'a thrown function';
const LOCK_TIMEOUT = 'canceling statement due to lock timeout';
const GIVEN_TEXT = 'a line of the translation';
const GIVEN_NUMBER = 90417;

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

/** A proxy that throws on every touch, its kind included. */
function revokedProxy(): object {
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  return revocable.proxy;
}

/** The database's failure, as the driver throws it. */
function lockTimeout(): Error {
  return Object.assign(new Error(LOCK_TIMEOUT), { code: '55P03' });
}

/** A failed query as drizzle throws it: its own message holds the statement and the values. */
function failedQuery(cause?: Error): DrizzleQueryError {
  return new DrizzleQueryError(
    'update "jobs" set "closed_reason" = $1 where "id" = $2',
    [GIVEN_TEXT, GIVEN_NUMBER],
    cause,
  );
}

/** Ninety-nine errors named e0 to e98, then the given value. */
function ninetyNineThen(last: unknown): AggregateError {
  const first = Array.from({ length: 99 }, (_, index) => new Error(`e${index}`));
  return new AggregateError([...first, last], '');
}

/** The given error, its message replaced by the given value, as code that sets it by hand can. */
function withMessage<Thrown extends Error>(error: Thrown, message: unknown): Thrown {
  Object.defineProperty(error, 'message', { value: message });
  return error;
}

/** An error of a service as some libraries write it: its message set from options without one. */
class ServiceError extends Error {
  constructor(options: { message?: string; cause?: unknown }) {
    super(options.message, { cause: options.cause });
    this.name = 'ServiceError';
    Object.assign(this, { message: options.message });
  }
}

describe('reasonOf', () => {
  test('an error gives its message', () => {
    expect(reasonOf(new Error('the disk is full'))).toBe('the disk is full');
  });

  test('a thrown value that is not an error gives its text', () => {
    const values: unknown[] = ['a string', 42, null, undefined];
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

  test('a bigint, a boolean and a symbol give their text', () => {
    const values: unknown[] = [10n, false, Symbol('a symbol')];
    for (const value of values) {
      expect(reasonOf(value)).toBe(String(value));
    }
  });

  test('a number, a bigint, a boolean, a symbol, null and undefined never give a blank text', () => {
    const values: unknown[] = [0, 0n, false, Symbol(), Symbol(''), Symbol('  '), null, undefined];
    for (const value of values) {
      const reason = reasonOf(value);
      expect(reason).toBe(String(value));
      expect(reason.trim()).not.toBe('');
    }
  });

  test('a thrown function gives its kind, not its text', () => {
    expect(reasonOf(function work() {})).toBe(THROWN_FUNCTION);
  });

  test('a thrown function whose text is blank gives its kind', () => {
    const value = Object.assign(() => {}, { toString: () => '   ' });
    expect(reasonOf(value)).toBe(THROWN_FUNCTION);
  });

  test('a thrown function whose text cannot be read gives its kind', () => {
    const value = Object.assign(() => {}, {
      toString() {
        throw new Error('no text');
      },
    });
    expect(reasonOf(value)).toBe(THROWN_FUNCTION);
  });

  test('a thrown function with a message of text gives its message', () => {
    expect(reasonOf(Object.assign(() => {}, { message: 'rate limited' }))).toBe('rate limited');
  });

  test('a class thrown without new gives the kind of a function', () => {
    expect(reasonOf(TypeError)).toBe(THROWN_FUNCTION);
  });

  test('an error with no message, or one of spaces, says so', () => {
    expect(reasonOf(new Error())).toBe(NO_MESSAGE);
    expect(reasonOf(new Error('   '))).toBe(NO_MESSAGE);
  });

  test('a thrown string with no text says so', () => {
    expect(reasonOf('')).toBe('a thrown string with no text');
    expect(reasonOf('  ')).toBe('a thrown string with no text');
  });

  test('an empty aggregate with no message says so, with its name', () => {
    expect(reasonOf(new AggregateError([], ''))).toBe(`${NO_MESSAGE} (AggregateError)`);
  });

  test('an aggregate of errors with no message says so for each', () => {
    expect(reasonOf(new AggregateError([new Error()], ''))).toBe(NO_MESSAGE);
    const two = new AggregateError([new Error(), new Error()], '');
    expect(reasonOf(two)).toBe(`${NO_MESSAGE}; ${NO_MESSAGE}`);
  });

  test('an error with no message gives the reason of its cause', () => {
    expect(reasonOf(new Error('', { cause: new Error('real') }))).toBe('real');
  });

  test('an abort with no message says so, with its name', () => {
    expect(reasonOf(new DOMException('', 'AbortError'))).toBe(`${NO_MESSAGE} (AbortError)`);
  });

  test('an error with no message that is its own cause says so', () => {
    const error = new Error('');
    error.cause = error;
    expect(reasonOf(error)).toBe(NO_MESSAGE);
  });

  test('a thrown object gives its message', () => {
    expect(reasonOf({ message: 'rate limited' })).toBe('rate limited');
  });

  test('a thrown object without a message of text gives its kind, and never its text', () => {
    const values: unknown[] = [
      {},
      { key: 'value' },
      { message: '  ' },
      { message: 42 },
      Object.create(null),
      ['a'],
      {
        toString() {
          throw new Error('no text');
        },
      },
      { toString: () => ({}), valueOf: () => ({}) },
    ];
    for (const value of values) {
      expect(reasonOf(value)).toBe(THROWN_OBJECT);
    }
  });

  test('a value whose text cannot be read gives the stand-in', () => {
    expect(reasonOf(revokedProxy())).toBe(UNREADABLE_REASON);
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

  test('an error whose message is a number has no message', () => {
    expect(reasonOf(withMessage(new Error('replaced'), 42))).toBe(NO_MESSAGE);
  });

  test('an error whose message is set to undefined gives the reason of its cause', () => {
    const error = new ServiceError({ cause: new Error('the real reason') });
    expect(reasonOf(error)).toBe('the real reason');
  });

  test('an error whose message is set to undefined, with no cause, says so with its name', () => {
    expect(reasonOf(new ServiceError({}))).toBe(`${NO_MESSAGE} (ServiceError)`);
  });

  test('an error whose message is a function has no message, and none of its source', () => {
    const reason = reasonOf(
      withMessage(new Error('replaced'), function secretSource() {
        return 'a line of the translation';
      }),
    );
    expect(reason).toBe(NO_MESSAGE);
    expect(reason).not.toContain('secretSource');
  });

  test('an error whose message is an object, null or a symbol has no message', () => {
    const messages: unknown[] = [{ key: 'value' }, null, Symbol('a symbol')];
    for (const message of messages) {
      expect(reasonOf(withMessage(new Error('replaced'), message))).toBe(NO_MESSAGE);
    }
  });

  test('an error whose message is an object with a throwing toString has no message', () => {
    const message = {
      toString() {
        throw new Error('no text');
      },
    };
    expect(reasonOf(withMessage(new Error('replaced'), message))).toBe(NO_MESSAGE);
  });

  test('an aggregate whose message is undefined gives its inner reasons', () => {
    const error = new AggregateError([new Error('first'), new Error('second')], '');
    expect(reasonOf(withMessage(error, undefined))).toBe('first; second');
  });

  test('a failed query gives the database reason it wraps', () => {
    expect(reasonOf(failedQuery(lockTimeout()))).toBe(LOCK_TIMEOUT);
  });

  test('a failed query with no cause says a query failed', () => {
    expect(reasonOf(failedQuery())).toBe('a database query failed');
  });

  test('a failed query inside a failed query, an aggregate or an empty error gives the database reason', () => {
    const values: unknown[] = [
      new DrizzleQueryError('select 1', [], failedQuery(lockTimeout())),
      new AggregateError([failedQuery(lockTimeout())], ''),
      new Error('', { cause: failedQuery(lockTimeout()) }),
    ];
    for (const value of values) {
      expect(reasonOf(value)).toBe(LOCK_TIMEOUT);
    }
  });

  test('a failed query gives none of the values given to it', () => {
    for (const value of [failedQuery(lockTimeout()), failedQuery()]) {
      const reason = reasonOf(value);
      expect(reason).not.toContain('params');
      expect(reason).not.toContain(GIVEN_TEXT);
      expect(reason).not.toContain(String(GIVEN_NUMBER));
    }
  });

  test('a null character and a lone surrogate become the replacement character', () => {
    expect(reasonOf(new Error('a\u0000b'))).toBe('a\uFFFDb');
    expect(reasonOf(new Error('a\ud800b'))).toBe('a\uFFFDb');
  });

  test('a message of 3,000 characters gives its first 2,000 and the mark', () => {
    const message = 'abc'.repeat(1000);
    expect(reasonOf(new Error(message))).toBe(`${message.slice(0, REASON_LIMIT)}${CUT_MARK}`);
  });

  test('a cut through a pair of surrogates leaves no lone half', () => {
    const message = `${'x'.repeat(REASON_LIMIT - 1)}\u{1f600}more`;
    expect(reasonOf(new Error(message))).toBe(`${'x'.repeat(REASON_LIMIT - 1)}\uFFFD${CUT_MARK}`);
  });

  test('a hundred messages of ten million characters give 2,000 characters and the mark', () => {
    const huge = 'x'.repeat(HUGE_MESSAGE_LENGTH);
    const error = new AggregateError(
      Array.from({ length: 100 }, () => new Error(huge)),
      '',
    );
    const started = performance.now();
    const reason = reasonOf(error);
    expect(performance.now() - started).toBeLessThan(HUGE_READING_LIMIT_MS);
    expect(reason).toBe(`${'x'.repeat(REASON_LIMIT)}${CUT_MARK}`);
  });

  test('an aggregate whose inner reasons are not a list gives the stand-in', () => {
    const error = new AggregateError([], '');
    Object.defineProperty(error, 'errors', { value: 7 });
    expect(reasonOf(error)).toBe(UNREADABLE_REASON);
  });

  test('an aggregate that holds itself gives a text', () => {
    expect(reasonOf(holdingItself(1))).toBe(UNREADABLE_REASON);
  });

  test('an aggregate that holds itself a hundred times gives a text cut at 2,000 characters', () => {
    const error = holdingItself(100);
    const started = performance.now();
    const reason = reasonOf(error);
    expect(performance.now() - started).toBeLessThan(READING_LIMIT_MS);
    // A hundred stand-ins are longer than a reason may be.
    expect(reason.length).toBe(REASON_LIMIT + CUT_MARK.length);
    expect(reason.endsWith(CUT_MARK)).toBe(true);
    const whole = reason.slice(0, REASON_LIMIT).split('; ').slice(0, -1);
    expect(whole.every((part) => part === UNREADABLE_REASON)).toBe(true);
  });

  test('an aggregate of an error and an unreadable value gives both', () => {
    const error = new AggregateError([new Error('first'), revokedProxy()], '');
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

  test('an aggregate left out when the count ran out gives no part', () => {
    const read = Array.from({ length: 99 }, (_, index) => `e${index}`).join('; ');
    const lastTwo = (): AggregateError =>
      new AggregateError([new Error('in1'), new Error('in2')], '');
    const values: unknown[] = [
      ninetyNineThen(lastTwo()),
      ninetyNineThen(new Error('', { cause: lastTwo() })),
      ninetyNineThen(new DrizzleQueryError('select 1', [], lastTwo())),
    ];
    for (const value of values) {
      expect(reasonOf(value)).toBe(`${read}; and more`);
    }
  });
});
