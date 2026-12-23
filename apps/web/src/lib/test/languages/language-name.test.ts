// @vitest-environment happy-dom
import { beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { languageName, languageNames } from '../../tools/languages/index.ts';

beforeEach(() => {
  setLocale('en');
});

test.each([
  { language: 'en', name: 'Japanese' },
  { language: 'ru', name: 'японский' },
  { language: 'zh-Hans', name: '日语' },
  { language: 'ko', name: '일본어' },
] as const)('a language has its name in the interface language $language', ({ language, name }) => {
  setLocale(language);

  expect(languageName('ja')).toBe(name);
});

test('a script and a region are told in the name', () => {
  expect(languageName('zh-Hans')).toBe('Simplified Chinese');
  expect(languageName('pt-BR')).toBe('Brazilian Portuguese');
});

test('a tag that names no known language is given as it is', () => {
  expect(languageName('qaa')).toBe('qaa');
});

test('several languages are one list in their order', () => {
  expect(languageNames(['ru'])).toBe('Russian');
  expect(languageNames(['ru', 'ko'])).toBe('Russian and Korean');
});
