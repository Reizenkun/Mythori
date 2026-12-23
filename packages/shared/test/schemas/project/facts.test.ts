import { describe, expect, test } from 'vitest';
import {
  FACT_TEXT_MAX_CHARACTERS,
  factName,
  factText,
} from '../../../src/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '../../../src/schemas/project/projects.ts';

const NULL_CHARACTER = '\u0000';
const LONE_HIGH_SURROGATE = '\uD83D';

describe('factText', () => {
  test('takes the longest text and keeps the white space around one', () => {
    const longest = '字'.repeat(FACT_TEXT_MAX_CHARACTERS);
    expect(factText.parse(longest)).toBe(longest);
    expect(factText.parse(' speaks\ncurtly ')).toBe(' speaks\ncurtly ');
  });

  test.each([
    ['an empty text', ''],
    ['a blank text', ' \n\u3000'],
    ['a text longer than the longest', 'm'.repeat(FACT_TEXT_MAX_CHARACTERS + 1)],
    ['a null character', `a${NULL_CHARACTER}b`],
    ['a lone half of a surrogate pair', `a${LONE_HIGH_SURROGATE}b`],
  ])('refuses %s', (_, text) => {
    expect(factText.safeParse(text).success).toBe(false);
  });
});

describe('factName', () => {
  test('takes the longest name, which an index can hold', () => {
    const longest = '字'.repeat(KEY_MAX_CHARACTERS);
    expect(factName.parse(longest)).toBe(longest);
  });

  test.each([
    ['an empty name', ''],
    ['a blank name', ' \u3000'],
    ['a name longer than the longest', 'm'.repeat(KEY_MAX_CHARACTERS + 1)],
    ['a null character', `a${NULL_CHARACTER}b`],
    ['a lone half of a surrogate pair', `a${LONE_HIGH_SURROGATE}b`],
  ])('refuses %s', (_, name) => {
    expect(factName.safeParse(name).success).toBe(false);
  });
});
