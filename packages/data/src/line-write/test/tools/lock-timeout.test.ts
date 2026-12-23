import { DrizzleQueryError } from 'drizzle-orm/errors';
import { expect, test } from 'vitest';
import { isLockTimeout } from '../../tools/lock-timeout.ts';

const LOCK_NOT_AVAILABLE = '55P03';
const UNIQUE_VIOLATION = '23505';

/** An error of the driver, with PostgreSQL's code. */
function driverError(code: string): Error {
  return Object.assign(new Error('the statement failed'), { code });
}

/** The driver's error under so many errors, each the cause of the one above it. */
function under(depth: number): Error {
  let error = driverError(LOCK_NOT_AVAILABLE);
  for (let step = 0; step < depth; step += 1) {
    error = new Error('a failure above it', { cause: error });
  }
  return error;
}

function causeOfItself(): Error {
  const error = new Error('a circle');
  error.cause = error;
  return error;
}

const throwing = (): never => {
  throw new Error('this cannot be read');
};

const throwingCause = Object.defineProperty(new Error('its cause throws'), 'cause', {
  get: throwing,
});

test.each<[string, unknown]>([
  [
    "drizzle's error with the driver's as its cause",
    new DrizzleQueryError('select 1', [], driverError(LOCK_NOT_AVAILABLE)),
  ],
  ['an object with the code itself', { code: LOCK_NOT_AVAILABLE }],
])('%s says that a wait for a lock ran out', (_, error) => {
  expect(isLockTimeout(error)).toBe(true);
});

test.each<[string, unknown]>([
  ['an error with another code', driverError(UNIQUE_VIOLATION)],
  ['a string', LOCK_NOT_AVAILABLE],
  ['null', null],
  ['undefined', undefined],
  ['a number', 55],
  ['an error that is its own cause', causeOfItself()],
  ['an error whose cause throws when read', throwingCause],
  ['a proxy that throws on every read', new Proxy({}, { get: throwing })],
])('%s does not', (_, error) => {
  expect(isLockTimeout(error)).toBe(false);
});

test('the code is looked for five causes down and no further', () => {
  expect([isLockTimeout(under(5)), isLockTimeout(under(6))]).toEqual([true, false]);
});
