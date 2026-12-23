import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  LANGUAGE_TAG_INPUT_MAX_CHARACTERS,
  LANGUAGE_TAG_MAX_CHARACTERS,
  languageTag,
} from '../../../src/schemas/project/languages.ts';

const NULL_CHARACTER = '\u0000';

// Well-formed, so that only its length can refuse it.
const LONGEST_TAG = 'en-abcdefgh-bcdefghi-cdefghij-defgh';

function issueCodes(tag: unknown): string[] {
  const issues = languageTag.safeParse(tag).error?.issues ?? [];
  return issues.map((issue) => issue.code);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('languageTag', () => {
  test.each([
    ['a language', 'ru'],
    ['a language of three letters without a shorter code', 'fil'],
    ['a language with its script', 'zh-Hans'],
    ['a script the language is usually written in', 'ru-Cyrl'],
    ['a script it is written in beside another', 'sr-Latn'],
    ['a language with its region', 'pt-BR'],
    ['a region the language is usual in', 'ru-RU'],
    ['a region that is a number', 'es-419'],
    ['a language with its script and region', 'sr-Latn-RS'],
    ['a variant that is a number', 'de-1901'],
    ['a variant that is a word', 'ca-valencia'],
    ['the longest tag', LONGEST_TAG],
    // Only the form is checked: none of these names one language.
    ['an unknown language', 'und'],
    ['several languages', 'mul'],
    ['a code that is not registered', 'zz'],
  ])('gives back %s as it is', (_, tag) => {
    expect(languageTag.parse(tag)).toBe(tag);
  });

  test.each([
    ['the wrong case', 'EN-us', 'en-US'],
    ['the wrong case of a script', 'sr-latn-rs', 'sr-Latn-RS'],
    ['a code that was replaced', 'iw', 'he'],
    ['a code of three letters that has one of two', 'jpn', 'ja'],
    // `Intl.getCanonicalLocales` leaves these two as they are, and rewrites `TW` and `twi`.
    ['a code counted to a wider language', 'tw', 'ak'],
    ['the same code in capitals', 'TW', 'ak'],
    ['a code replaced by one of three letters', 'bh', 'bho'],
    ['a code of three letters before a script', 'cmn-Hans', 'zh-Hans'],
    ['a code that became a language and a script', 'sh', 'sr-Latn'],
    ['variants out of their order', 'sl-rozaj-biske', 'sl-biske-rozaj'],
  ])('rewrites %s, and leaves the result alone after that', (_, tag, canonical) => {
    expect(languageTag.parse(tag)).toBe(canonical);
    expect(languageTag.parse(canonical)).toBe(canonical);
  });

  test.each([
    ['an empty tag', ''],
    ['one letter', 'x'],
    ['four letters', 'abcd'],
    ['an underscore', 'ru_RU'],
    ['a hyphen at the end', 'ru-'],
    ['a space at the end', 'ko '],
    ['a null character', NULL_CHARACTER],
    ['a null character after a language', `ru${NULL_CHARACTER}`],
    ['a private tag', 'x-foo'],
    ['a tag registered before the present form', 'i-klingon'],
    ['a language inside a language', 'zh-cmn-Hans'],
    ['a kind of digits', 'ru-u-nu-latn'],
    ['an extension that is written as a variant too', 'ru-u-va-posix'],
    ['a variant that becomes an extension', 'en-US-posix'],
    ['the language a text was transformed from', 'en-t-ja'],
    ['a private part', 'en-x-foo'],
    ['an extension nobody registered', 'en-a-bbb'],
  ])('refuses %s', (_, tag) => {
    expect(issueCodes(tag)).toEqual(['custom']);
  });

  test('refuses what is no text', () => {
    expect(issueCodes(7)).toEqual(['invalid_type']);
  });

  test('refuses a well-formed tag one character over the limit, for its length', () => {
    expect(LONGEST_TAG).toHaveLength(LANGUAGE_TAG_MAX_CHARACTERS);
    expect(issueCodes(`${LONGEST_TAG}i`)).toEqual(['too_big']);
  });

  test('counts the canonical form, which can be longer or shorter than the tag', () => {
    const growing = LONGEST_TAG.replace('en-', 'sh-');
    expect(growing).toHaveLength(LANGUAGE_TAG_MAX_CHARACTERS);
    expect(issueCodes(growing)).toEqual(['too_big']);

    const shrinking = LONGEST_TAG.replace('en-', 'cmn-');
    expect(shrinking.length).toBeGreaterThan(LANGUAGE_TAG_MAX_CHARACTERS);
    expect(languageTag.parse(shrinking)).toBe(LONGEST_TAG.replace('en-', 'zh-'));
  });

  test.each([
    ['at the limit of a text read as a tag', LANGUAGE_TAG_INPUT_MAX_CHARACTERS, 1, 'custom'],
    ['one over it', LANGUAGE_TAG_INPUT_MAX_CHARACTERS + 1, 0, 'too_big'],
    ['far over it', 100_000, 0, 'too_big'],
  ])('a text %s reaches Intl or is refused before it', (_, length, calls, code) => {
    const locale = vi.spyOn(Intl, 'Locale');
    expect(issueCodes('a'.repeat(length))).toEqual([code]);
    expect(locale).toHaveBeenCalledTimes(calls);
  });
});
