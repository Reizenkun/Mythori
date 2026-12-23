import { describe, expect, test } from 'vitest';
import {
  LANGUAGE_TAG_MAX_CHARACTERS,
  languageTag,
} from '../../../src/schemas/project/languages.ts';

const NULL_CHARACTER = '\u0000';

// Well-formed, so that only its length can refuse it.
const LONGEST_TAG = 'en-abcdefgh-bcdefghi-cdefghij-defgh';

describe('languageTag', () => {
  test.each([
    ['a language', 'ru'],
    ['a language of three letters without a shorter code', 'fil'],
    ['a language with its script', 'zh-Hans'],
    ['a language with its region', 'pt-BR'],
    ['a language with both', 'sr-Latn-RS'],
    ['the longest tag', LONGEST_TAG],
    // Only the form is checked: no language is registered under this code.
    ['a well-formed tag that names no language', 'zz'],
  ])('gives back %s as it is', (_, tag) => {
    expect(languageTag.parse(tag)).toBe(tag);
  });

  test.each([
    ['the wrong case', 'EN-us', 'en-US'],
    ['the wrong case of a script', 'sr-latn-rs', 'sr-Latn-RS'],
    ['a code that was replaced', 'iw', 'he'],
    ['a code of three letters that has one of two', 'jpn', 'ja'],
    ['a code that became a language and a script', 'sh', 'sr-Latn'],
  ])('rewrites %s, and leaves the result alone after that', (_, tag, canonical) => {
    expect(languageTag.parse(tag)).toBe(canonical);
    expect(languageTag.parse(canonical)).toBe(canonical);
  });

  test.each([
    ['an empty tag', ''],
    ['one letter', 'x'],
    ['four letters', 'abcd'],
    ['an underscore', 'en_US'],
    ['a space at the end', 'ko '],
    ['a null character', NULL_CHARACTER],
    ['a null character after a language', `ru${NULL_CHARACTER}`],
    ['a thing that is no text', 7],
  ])('refuses %s', (_, tag) => {
    expect(languageTag.safeParse(tag).success).toBe(false);
  });

  test('refuses a well-formed tag one character over the limit, for its length', () => {
    const tag = `${LONGEST_TAG}i`;
    expect(LONGEST_TAG).toHaveLength(LANGUAGE_TAG_MAX_CHARACTERS);
    const issues = languageTag.safeParse(tag).error?.issues ?? [];
    expect(issues.map((issue) => issue.code)).toEqual(['too_big']);
  });

  test('counts the canonical form: a tag within the limit that grows over it is refused', () => {
    const tag = LONGEST_TAG.replace('en-', 'sh-');
    expect(tag).toHaveLength(LANGUAGE_TAG_MAX_CHARACTERS);
    const issues = languageTag.safeParse(tag).error?.issues ?? [];
    expect(issues.map((issue) => issue.code)).toEqual(['too_big']);
  });
});
