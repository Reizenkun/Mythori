import { describe, expect, test } from 'vitest';
import { failureText } from '../../tools/failure-text.ts';

const TOKEN = 'marked-token-7f20';
const UNREADABLE = 'a failure whose text cannot be read';
const WITHHELD = 'a failure whose text holds the launch token';

// Any look at a revoked proxy throws, instanceof included.
function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function errorWithMessage(descriptor: PropertyDescriptor): Error {
  const error = new Error('replaced');
  Object.defineProperty(error, 'message', descriptor);
  return error;
}

function throwingMessage(): never {
  throw new Error(`the message is gone, and so is ${TOKEN}`);
}

const unreadable = [
  { name: 'a string', thrown: 'broken' },
  { name: 'a string that holds the token', thrown: `broken by ${TOKEN}` },
  { name: 'a plain object', thrown: { message: 'broken' } },
  { name: 'a function', thrown: () => 'broken' },
  { name: 'null', thrown: null },
  { name: 'undefined', thrown: undefined },
  { name: 'a number', thrown: 7 },
  { name: 'a symbol', thrown: Symbol('broken') },
  { name: 'a proxy whose reading throws', thrown: revokedProxy() },
  {
    name: 'an object whose message getter throws',
    thrown: Object.defineProperty({}, 'message', { get: throwingMessage }),
  },
  {
    name: 'an error whose message getter throws',
    thrown: errorWithMessage({ get: throwingMessage }),
  },
  { name: 'an error whose message is not text', thrown: errorWithMessage({ value: { of: 7 } }) },
  { name: 'an error with an empty message', thrown: new Error('') },
  { name: 'an error with a blank message', thrown: new Error(' \n\t') },
];

describe('failureText', () => {
  test("gives an error's message as it stands", () => {
    expect(failureText(new TypeError('data cannot be reached: ECONNREFUSED'), TOKEN)).toBe(
      'data cannot be reached: ECONNREFUSED',
    );
  });

  test.each(unreadable)('$name is a failure whose text cannot be read', ({ thrown }) => {
    expect(failureText(thrown, TOKEN)).toBe(UNREADABLE);
  });

  test('withholds a text that holds the token', () => {
    expect(failureText(new Error(`header value "${TOKEN}" is refused`), TOKEN)).toBe(WITHHELD);
  });

  test('withholds nothing for an empty token', () => {
    const message = `header value "${TOKEN}" is refused`;
    expect(failureText(new Error(message), '')).toBe(message);
  });
});
