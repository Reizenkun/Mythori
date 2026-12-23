import { describe, expect, test } from 'vitest';
import { placeRules, storableText } from '../../../src/schemas/project/projects.ts';

const NULL_CHARACTER = '\u0000';
const LONE_HIGH_SURROGATE = '\uD83D';
const LONE_LOW_SURROGATE = '\uDE00';

describe('storableText', () => {
  test.each([
    ['an ordinary text', 'Good morning, 你好, доброе утро'],
    ['an empty text', ''],
    ['a whole surrogate pair', `${LONE_HIGH_SURROGATE}${LONE_LOW_SURROGATE}`],
    ['100,000 characters', 'm'.repeat(100_000)],
  ])('takes %s', (_, text) => {
    expect(storableText.parse(text)).toBe(text);
  });

  test.each([
    ['a null character', `a${NULL_CHARACTER}b`],
    ['a lone high surrogate', `a${LONE_HIGH_SURROGATE}b`],
    ['a lone low surrogate', `a${LONE_LOW_SURROGATE}b`],
  ])('refuses %s', (_, text) => {
    expect(storableText.safeParse(text).success).toBe(false);
  });
});

describe('placeRules', () => {
  test.each([
    ['no rule', {}],
    ['the forbidden characters', { forbiddenCharacters: ['[', '%'] }],
    ['the forbidden first characters', { forbiddenFirstCharacters: ['@'] }],
    ['the meaning of a leading digit', { leadingDigitMeaning: 'seconds until the choice closes' }],
    ['a leading digit without a meaning', { leadingDigitMeaning: null }],
    ['a name that may hold a space', { nameMayHoldSpace: true }],
    ['a name that may not hold a space', { nameMayHoldSpace: false }],
    ['a capacity in glyphs', { capacity: { unit: 'glyphs', perMessage: 80, perLogRecord: null } }],
    ['a capacity in bytes', { capacity: { unit: 'bytes', perMessage: null, perLogRecord: 255 } }],
    ['the rule of joining', { joinRule: 'one space' }],
    ['no joining', { joinRule: null }],
  ])('takes %s alone', (_, rules) => {
    expect(placeRules.parse(rules)).toEqual(rules);
  });

  test.each([
    ['a rule it does not know', { forbiddenLetters: ['['] }],
    ['a single text in place of a list', { forbiddenCharacters: '[%' }],
    ['a character the database cannot keep', { forbiddenCharacters: [NULL_CHARACTER] }],
    ['a first character the database cannot keep', { forbiddenFirstCharacters: [NULL_CHARACTER] }],
    ['a meaning the database cannot keep', { leadingDigitMeaning: LONE_HIGH_SURROGATE }],
    ['a rule of joining the database cannot keep', { joinRule: LONE_LOW_SURROGATE }],
    [
      'a unit it does not know',
      { capacity: { unit: 'pixels', perMessage: 80, perLogRecord: null } },
    ],
    ['a capacity of nothing', { capacity: { unit: 'glyphs', perMessage: 0, perLogRecord: null } }],
    ['a capacity that leaves out the log', { capacity: { unit: 'glyphs', perMessage: 80 } }],
    [
      'a number of a capacity it does not know',
      { capacity: { unit: 'glyphs', perMessage: 80, perLogRecord: null, perChoice: 20 } },
    ],
  ])('refuses %s', (_, rules) => {
    expect(placeRules.safeParse(rules).success).toBe(false);
  });
});
