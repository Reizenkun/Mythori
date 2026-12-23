import { describe, expect, test } from 'vitest';
import { causeOf } from '../../tools/refusal.ts';

const UNREADABLE = 'a failure whose text cannot be read';

function revoked(): unknown {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function errorWith(fields: PropertyDescriptorMap): unknown {
  return Object.defineProperties(new Error('a text'), fields);
}

describe('causeOf', () => {
  const TOLD = [
    { what: 'an error', error: new RangeError('no memory'), cause: 'RangeError: no memory' },
    {
      what: "an error with SQLite's number",
      error: Object.assign(new Error('malformed JSON'), { code: 'ERR_SQLITE_ERROR', errcode: 1 }),
      cause: 'SQLite error 1: malformed JSON',
    },
    { what: 'a text', error: 'нет места', cause: 'нет места' },
    { what: 'a long text', error: '字'.repeat(1000), cause: `${'字'.repeat(200)}…` },
    {
      what: 'an error with a long name and a long message',
      error: errorWith({ name: { value: 'n'.repeat(1000) }, message: { value: 'm'.repeat(1000) } }),
      cause: `${'n'.repeat(60)}…: ${'m'.repeat(200)}…`,
    },
  ];

  test.each(TOLD)('tells $what', ({ error, cause }) => {
    expect(causeOf(error)).toBe(cause);
  });

  const throwing = {
    get: () => {
      throw new Error('not to be read');
    },
  };
  // A function gives the value: some of them the runner cannot print in the name of a test.
  const UNTOLD: { what: string; thrown: () => unknown }[] = [
    { what: 'a plain object', thrown: () => ({ message: 'a text' }) },
    { what: 'an object without a prototype', thrown: () => Object.create(null) },
    { what: 'a function', thrown: () => () => 'a text' },
    { what: 'null', thrown: () => null },
    { what: 'undefined', thrown: () => undefined },
    { what: 'a number', thrown: () => 7 },
    { what: 'a symbol', thrown: () => Symbol('a text') },
    { what: 'a revoked proxy', thrown: revoked },
    { what: 'an error whose message throws', thrown: () => errorWith({ message: throwing }) },
    { what: 'an error whose name throws', thrown: () => errorWith({ name: throwing }) },
    {
      what: 'an error whose message is no text',
      thrown: () => errorWith({ message: { value: 7 } }),
    },
    { what: 'an error with a blank message', thrown: () => new Error(' \n') },
    { what: 'an empty text', thrown: () => '' },
  ];

  test.each(UNTOLD)('says of $what that it cannot be read', ({ thrown }) => {
    expect(causeOf(thrown())).toBe(UNREADABLE);
  });
});
