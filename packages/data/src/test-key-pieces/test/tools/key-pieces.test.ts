import { describe, expect, test } from 'vitest';
import { everyStringOf, holdsPieceOf, piecesOf } from '../../tools/key-pieces.ts';

// A made-up key, and its shortest piece as a service's words may hold it.
const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
const WITH_PIECE = `the key ${KEY.slice(0, 8)} is not valid`;

const DEEPEST_LEVEL = 20;

/** The value inside so many objects: it lies at that level, the outermost object at level 0. */
function atLevel(level: number, value: unknown): unknown {
  let outer = value;
  for (let i = 0; i < level; i++) outer = { inner: outer };
  return outer;
}

/** An object that holds itself, and the text after that. */
function holdingItself(text: string): object {
  const value: { self?: object; text?: string } = {};
  value.self = value;
  value.text = text;
  return value;
}

describe('piecesOf', () => {
  test.each([
    ['10 characters', 'abcdefghij', ['abcdefgh', 'bcdefghi', 'cdefghij']],
    ['8 characters', 'abcdefgh', ['abcdefgh']],
  ])('gives every stretch of 8 characters of a key of %s', (_, key, pieces) => {
    expect(piecesOf(key)).toEqual(pieces);
  });

  test('refuses a key of 7 characters', () => {
    expect(() => piecesOf('abcdefg')).toThrow('a key of 7 characters');
  });
});

describe('holdsPieceOf', () => {
  test.each([
    ['a string', WITH_PIECE],
    ['a value two levels down', { answer: { error: WITH_PIECE } }],
    ["a property's name", { [WITH_PIECE]: 1 }],
    ["an error's message", new Error(WITH_PIECE)],
    ["an error's cause", new Error('refused', { cause: WITH_PIECE })],
    ['an entry of an array', ['refused', WITH_PIECE]],
    ['a key of a map', new Map([[WITH_PIECE, 1]])],
    ['a value of a map', new Map([['error', WITH_PIECE]])],
    ['an entry of a set', new Set(['refused', WITH_PIECE])],
    ["the key's last characters", `ends in ${KEY.slice(-8)}`],
    ['a string after the value itself', holdingItself(WITH_PIECE)],
    ['an object at the deepest level read', atLevel(DEEPEST_LEVEL, { error: WITH_PIECE })],
  ])('finds a piece in %s', (_, value) => {
    expect(holdsPieceOf(value, KEY)).toBe(true);
  });

  test.each([
    ['7 characters of the key', `the key ${KEY.slice(0, 7)} is not valid`],
    ['a number', 4],
    ['null', null],
    ['undefined', undefined],
  ])('finds none in %s', (_, value) => {
    expect(holdsPieceOf(value, KEY)).toBe(false);
  });

  test('finds none in a value that holds itself and no piece, and reads it once', () => {
    const value = holdingItself('refused');
    expect(everyStringOf(value)).toEqual(['self', 'text', 'refused']);
    expect(holdsPieceOf(value, KEY)).toBe(false);
  });

  test.each([
    ['headers', { headers: new Headers({ 'x-api-key': KEY }) }, 'Headers cannot be read'],
    ['bytes', { body: new TextEncoder().encode(KEY) }, 'Uint8Array cannot be read'],
    [
      'an object past the deepest level',
      atLevel(DEEPEST_LEVEL + 1, { error: WITH_PIECE }),
      `deeper than ${DEEPEST_LEVEL} levels`,
    ],
  ])('refuses %s, which it cannot read', (_, value, message) => {
    expect(() => holdsPieceOf(value, KEY)).toThrow(message);
  });
});
