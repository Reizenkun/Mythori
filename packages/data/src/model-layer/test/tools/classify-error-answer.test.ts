import { describe, expect, test } from 'vitest';
import { answerOf, classifyThrown, ERROR_BODY_MAX_CHARACTERS } from '../../tools/classify-error.ts';

// What is kept of a service's failure is read out of the error the SDK threw, and which field
// holds it depends on how the failure came. A thrown value may be anything, so nothing here throws.

const BODY = '{"error":{"message":"overloaded"}}';
const TEXT = '{"oops';
const DATA = { message: 'gave up', code: 502 };
const DATA_JSON = '{"message":"gave up","code":502}';
const VALUE = { error: { message: 'no such event' } };
const VALUE_JSON = '{"error":{"message":"no such event"}}';

const LONG_BODY = 'x'.repeat(ERROR_BODY_MAX_CHARACTERS + 1);

const errorWith = (fields: object): Error => Object.assign(new Error('failed'), fields);

/** An error whose cause of the given depth is `last`: 1 is its own cause. */
function errorOver(depth: number, last: unknown): unknown {
  let error = last;
  for (let level = 0; level < depth; level++) error = new Error('failed', { cause: error });
  return error;
}

function naming(itself: Record<string, unknown>): object {
  itself.itself = itself;
  return itself;
}

function selfCaused(fields: object): Error {
  const error = errorWith(fields);
  error.cause = error;
  return error;
}

const throwing = (): never => {
  throw new Error('not to be read');
};

const namesItself = naming({ message: 'gave up' });
const nothing = () => undefined;

describe('answerOf: the field that holds what the service sent', () => {
  test.each<[string, unknown, string]>([
    ['a body', errorWith({ responseBody: BODY }), BODY],
    ['a body on a plain object', { responseBody: BODY }, BODY],
    ['a text', errorWith({ text: TEXT }), TEXT],
    ['a body and a text', errorWith({ responseBody: BODY, text: TEXT }), BODY],
    ['an empty body beside a text', errorWith({ responseBody: '', text: TEXT }), TEXT],
    ['a body that is a number beside a text', errorWith({ responseBody: 42, text: TEXT }), TEXT],
    ['a body that is an object beside a text', errorWith({ responseBody: DATA, text: TEXT }), TEXT],
    ['an empty text beside data', errorWith({ text: '', data: DATA }), DATA_JSON],
    ['a text that is a number beside data', errorWith({ text: 42, data: DATA }), DATA_JSON],
    ['a text that is an object beside data', errorWith({ text: {}, data: DATA }), DATA_JSON],
    ['a text and data', errorWith({ text: TEXT, data: DATA }), TEXT],
    ['data that is an object', errorWith({ data: DATA }), DATA_JSON],
    ['data that is a list', errorWith({ data: [DATA] }), `[${DATA_JSON}]`],
    ['data that is a string', errorWith({ data: 'gave up' }), 'gave up'],
    ['data and a value', errorWith({ data: DATA, value: VALUE }), DATA_JSON],
    ['a value that is an object', errorWith({ value: VALUE }), VALUE_JSON],
    ['a value that is a string', errorWith({ value: 'no such event' }), 'no such event'],
  ])('%s', (_, error, expected) => {
    expect(answerOf(error)).toBe(expected);
  });

  test.each<[string, unknown]>([
    ['empty', ''],
    ['a number', 42],
    ['null', null],
    ['a function', nothing],
    ['an object with nothing in it', {}],
    ['a list with nothing in it', []],
    ['an error', new Error('gave up')],
    ['a map', new Map([['message', 'gave up']])],
    ['an object that names itself', namesItself],
    ['an object that holds a BigInt', { code: 502n }],
    ['an object whose toJSON throws', { toJSON: throwing }],
    ['an object whose toJSON gives nothing', { toJSON: nothing }],
  ])('data that is %s, beside a value: the value', (_, data) => {
    expect(answerOf(errorWith({ data, value: VALUE }))).toBe(VALUE_JSON);
  });

  test.each<[string, unknown]>([
    ['empty', ''],
    ['null', null],
    ['a number', 123],
    ['a function', nothing],
    ['an object that names itself', namesItself],
  ])('a value that is %s, over a cause with a body: the body', (_, value) => {
    expect(answerOf(errorWith({ value, cause: { responseBody: BODY } }))).toBe(BODY);
  });

  test('a body that cannot be read, beside a text: the text', () => {
    const error = Object.defineProperty(errorWith({ text: TEXT }), 'responseBody', {
      get: throwing,
    });
    expect(answerOf(error)).toBe(TEXT);
  });

  test.each<[string, unknown, string]>([
    ['a body', errorWith({ responseBody: LONG_BODY }), LONG_BODY],
    ['data', errorWith({ data: { message: LONG_BODY } }), JSON.stringify({ message: LONG_BODY })],
  ])('%s over the limit: its first characters', (_, error, whole) => {
    expect(answerOf(error)).toBe(whole.slice(0, 20_000));
  });
});

describe('answerOf: the error that holds it', () => {
  test.each<[string, unknown, string | undefined]>([
    ['the first cause', errorOver(1, { responseBody: BODY }), BODY],
    ['the fourth cause', errorOver(4, { responseBody: BODY }), BODY],
    ['the fifth cause, not read', errorOver(5, { responseBody: BODY }), undefined],
    [
      'the outer one, before its cause',
      errorWith({ text: TEXT, cause: { responseBody: BODY } }),
      TEXT,
    ],
    ['one that is its own cause', selfCaused({ responseBody: BODY }), BODY],
    ['none, in one that is its own cause', selfCaused({}), undefined],
  ])('%s', (_, error, expected) => {
    expect(answerOf(error)).toBe(expected);
  });

  test.each<[string, unknown]>([
    ['a string', BODY],
    ['a number', 42],
    ['a symbol', Symbol('failed')],
    ['a function', Object.assign(() => undefined, { responseBody: BODY })],
    ['null', null],
    ['undefined', undefined],
    ['an object that lets nothing of it be read', new Proxy({}, { get: throwing })],
  ])('thrown %s: nothing', (_, thrown) => {
    expect(answerOf(thrown)).toBeUndefined();
  });
});

/** Lists inside one another, deeper than JSON can write on any stack. */
function nestedLists(depth: number): unknown {
  let nested: unknown = [];
  for (let level = 0; level < depth; level++) nested = [nested];
  return nested;
}

describe('classifyThrown: an error in the place of an answer that JSON cannot write', () => {
  test.each<[string, () => unknown]>([
    ['nested too deep', () => nestedLists(100_000)],
    ['that holds itself', () => namesItself],
  ])('%s: a passing failure in the words of the thrown error', (_, make) => {
    const error = make();
    expect(() => JSON.stringify(error)).toThrow();
    const thrown = Object.assign(new Error('boom'), { value: { error } });
    expect(classifyThrown(thrown)).toEqual({ errorClass: 'transient', detail: 'boom' });
  });
});
