import { describe, expect, test } from 'vitest';
import {
  KEY_MAX_CHARACTERS,
  keyText,
  placeRules,
  rulesByPlace,
  storableText,
  TRANSLATION_MAX_CHARACTERS,
  translationText,
} from '../../../src/schemas/project/projects.ts';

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

describe('keyText', () => {
  test('takes a key of the greatest length, which an index can hold in any script', () => {
    const key = '字'.repeat(KEY_MAX_CHARACTERS);
    expect(keyText.parse(key)).toBe(key);
    expect(new TextEncoder().encode(key)).toHaveLength(1500);
  });

  test.each([
    ['an empty key', ''],
    ['a key longer than the greatest', 'k'.repeat(KEY_MAX_CHARACTERS + 1)],
    ['a key the database cannot keep', `scene${NULL_CHARACTER}`],
  ])('refuses %s', (_, key) => {
    expect(keyText.safeParse(key).success).toBe(false);
  });
});

describe('translationText', () => {
  test('takes the longest text and keeps the white space around one', () => {
    const longest = 'm'.repeat(TRANSLATION_MAX_CHARACTERS);
    expect(translationText.parse(longest)).toBe(longest);
    expect(translationText.parse(' Good morning. ')).toBe(' Good morning. ');
  });

  test.each([
    ['an empty text', ''],
    ['a blank text', ' \n\u3000'],
    ['a text longer than the longest', 'm'.repeat(TRANSLATION_MAX_CHARACTERS + 1)],
    ['a null character', `a${NULL_CHARACTER}b`],
    ['a lone half of a surrogate pair', `a${LONE_HIGH_SURROGATE}b`],
  ])('refuses %s', (_, text) => {
    expect(translationText.safeParse(text).success).toBe(false);
  });
});

describe('placeRules', () => {
  test.each([
    ['no rule', {}],
    ['the forbidden characters', { forbiddenCharacters: ['[', '%', '「'] }],
    ['no forbidden character', { forbiddenCharacters: [] }],
    ['a forbidden character of two halves', { forbiddenCharacters: ['𠀋'] }],
    ['a forbidden character given twice', { forbiddenCharacters: ['[', '['] }],
    ['the forbidden first characters', { forbiddenFirstCharacters: ['@', '𠀋'] }],
    ['the meaning of a leading digit', { leadingDigitMeaning: 'seconds until the choice closes' }],
    ['a leading digit without a meaning', { leadingDigitMeaning: null }],
    ['a name that may hold a space', { nameMayHoldSpace: true }],
    ['a name that may not hold a space', { nameMayHoldSpace: false }],
    ['a capacity nobody measured', { capacity: {} }],
    ['a capacity in glyphs', { capacity: { perMessage: { glyphs: 80 } } }],
    ['a capacity in bytes', { capacity: { perLogRecord: { bytes: 255 } } }],
    [
      'a capacity in both, with no limit of one kind',
      { capacity: { perMessage: { glyphs: 80, bytes: 255 }, perLogRecord: { glyphs: null } } },
    ],
    [
      'a replacement anywhere and one at the start',
      {
        replacements: [
          { character: ',', replacement: '，', where: 'anywhere' },
          { character: '𠀋', replacement: '#', where: 'first' },
        ],
      },
    ],
    ['no replacement', { replacements: [] }],
    ['the rule of joining', { joinRule: 'one space' }],
    ['no joining', { joinRule: null }],
  ])('takes %s alone', (_, rules) => {
    expect(placeRules.parse(rules)).toEqual(rules);
  });

  test.each([
    ['a rule it does not know', { forbiddenLetters: ['['] }],
    ['a single text in place of a list', { forbiddenCharacters: '[' }],
    ['a forbidden character that is empty', { forbiddenCharacters: [''] }],
    ['two forbidden characters in one', { forbiddenCharacters: ['ab'] }],
    ['a letter with a combining mark', { forbiddenCharacters: ['e\u0301'] }],
    ['a character the database cannot keep', { forbiddenCharacters: [NULL_CHARACTER] }],
    ['a first character that is empty', { forbiddenFirstCharacters: [''] }],
    ['two first characters in one', { forbiddenFirstCharacters: ['ab'] }],
    ['a first character the database cannot keep', { forbiddenFirstCharacters: [NULL_CHARACTER] }],
    ['an empty meaning', { leadingDigitMeaning: '' }],
    ['a meaning the database cannot keep', { leadingDigitMeaning: LONE_HIGH_SURROGATE }],
    [
      'a replacement of two characters',
      { replacements: [{ character: 'ab', replacement: 'c', where: 'anywhere' }] },
    ],
    [
      'a replacement by two characters',
      { replacements: [{ character: 'a', replacement: 'bc', where: 'anywhere' }] },
    ],
    [
      'a replacement of a character by itself',
      { replacements: [{ character: 'a', replacement: 'a', where: 'anywhere' }] },
    ],
    [
      'a replacement by nothing',
      { replacements: [{ character: 'a', replacement: '', where: 'anywhere' }] },
    ],
    [
      'a replacement by a character the database cannot keep',
      { replacements: [{ character: 'a', replacement: NULL_CHARACTER, where: 'anywhere' }] },
    ],
    [
      'a replacement at a place it does not know',
      { replacements: [{ character: 'a', replacement: 'b', where: 'last' }] },
    ],
    [
      'a replacement that does not say where',
      { replacements: [{ character: 'a', replacement: 'b' }] },
    ],
    [
      'a replacement with a field it does not know',
      { replacements: [{ character: 'a', replacement: 'b', where: 'first', when: 'always' }] },
    ],
    ['an empty rule of joining', { joinRule: '' }],
    ['a rule of joining the database cannot keep', { joinRule: LONE_LOW_SURROGATE }],
    ['a capacity it does not know', { capacity: { perChoice: { glyphs: 20 } } }],
    ['a measure it does not know', { capacity: { perMessage: { pixels: 640 } } }],
    ['a capacity of nothing', { capacity: { perMessage: { glyphs: 0 } } }],
    ['a capacity that is not whole', { capacity: { perLogRecord: { bytes: 1.5 } } }],
    ['a capacity with no measure', { capacity: { perMessage: 80 } }],
  ])('refuses %s', (_, rules) => {
    expect(placeRules.safeParse(rules).success).toBe(false);
  });
});

describe('rulesByPlace', () => {
  test.each([
    ['no place', {}],
    ['a place with no rule', { talk: {} }],
    [
      'the rules of two places',
      {
        talk: { capacity: { perMessage: { glyphs: 30 } } },
        メニュー: { forbiddenCharacters: ['#'] },
      },
    ],
  ])('takes %s', (_, rules) => {
    expect(rulesByPlace.parse(rules)).toEqual(rules);
  });

  test.each([
    ['a place without a name', { '': {} }],
    ['a name the database cannot keep', { [`talk${NULL_CHARACTER}`]: {} }],
    ['a rule placeRules does not know', { talk: { forbiddenLetters: ['#'] } }],
    ['a place whose rules are a list', { talk: [] }],
  ])('refuses %s', (_, rules) => {
    expect(rulesByPlace.safeParse(rules).success).toBe(false);
  });
});
