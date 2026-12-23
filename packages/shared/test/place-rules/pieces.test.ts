import { describe, expect, test } from 'vitest';
import { glyphCount, textPieces } from '../../src/place-rules/pieces.ts';
import type { TextPiece } from '../../src/types/project/place-rules.ts';

const plain = (text: string): TextPiece => ({ text, isToken: false });
const token = (text: string): TextPiece => ({ text, isToken: true });

describe('textPieces', () => {
  test.each<[string, string, string[], TextPiece[]]>([
    ['an empty text', '', ['<b>'], []],
    ['a text with no token of the list', 'Good day', ['<b>'], [plain('Good day')]],
    ['a text and no list', '<b>Good day', [], [plain('<b>Good day')]],
    ['a token at the start', '<b>Good day', ['<b>'], [token('<b>'), plain('Good day')]],
    ['a token inside', 'Good<b>day', ['<b>'], [plain('Good'), token('<b>'), plain('day')]],
    ['a token at the end', 'Good day<b>', ['<b>'], [plain('Good day'), token('<b>')]],
    [
      'two tokens side by side',
      'a<b><i>',
      ['<b>', '<i>'],
      [plain('a'), token('<b>'), token('<i>')],
    ],
    ['a text that is one token', '<b>', ['<b>'], [token('<b>')]],
    ['a token the text does not finish', 'Good <b', ['<b>'], [plain('Good <b')]],
    ['a token given twice', 'a<b>', ['<b>', '<b>'], [plain('a'), token('<b>')]],
    ['an empty token', 'a<b>', ['', '<b>'], [plain('a'), token('<b>')]],
    [
      'the marks of a pattern in a token',
      'a.*b',
      ['.*', '.'],
      [plain('a'), token('.*'), plain('b')],
    ],
    ['characters of two halves', '𠀋<b>𠀋', ['<b>'], [plain('𠀋'), token('<b>'), plain('𠀋')]],
  ])('cuts %s', (_, text, tokens, pieces) => {
    expect(textPieces(text, tokens)).toEqual(pieces);
  });

  test.each([
    ['the short one first', ['%', '%%', '%%name']],
    ['the long one first', ['%%name', '%%', '%']],
  ])('takes the longest token that fits when the list has %s', (_, tokens) => {
    expect(textPieces('%%name%%%na', tokens)).toEqual([
      token('%%name'),
      token('%%'),
      token('%'),
      plain('na'),
    ]);
  });

  test('leaves the list as it was given', () => {
    const tokens = ['%', '%%'];
    textPieces('a%%', tokens);
    expect(tokens).toEqual(['%', '%%']);
  });

  test.each(['plain text', '<b>bold</b> and \n not', '<b<b>>', '<b><b><b>', ' ', ''])(
    'the pieces of %j joined give the text back',
    (text) => {
      const pieces = textPieces(text, ['<b>', '</b>', '\n', '<']);
      expect(pieces.map((piece) => piece.text).join('')).toBe(text);
    },
  );
});

describe('glyphCount', () => {
  test.each<[string, string, string[], number]>([
    ['an empty text', '', [], 0],
    ['white space', ' \u3000', [], 2],
    ['a character of two halves once', '𠀋a', [], 2],
    ['a letter and its combining mark apart', 'e\u0301', [], 2],
    ['nothing of a token', '<b>Good</b>\nday', ['<b>', '</b>', '\n'], 7],
    ['a tag the list does not have', '<b>Good', ['<i>'], 7],
    ['a text of tokens alone', '<b><b>', ['<b>'], 0],
  ])('counts %s', (_, text, tokens, glyphs) => {
    expect(glyphCount(text, tokens)).toBe(glyphs);
  });
});
