// @vitest-environment happy-dom
import { beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { fieldText, touchedText, valueText } from '../../tools/fact-text/index.ts';

beforeEach(() => {
  setLocale('en');
});

test('a gender is told in words, and the same word in another field as it is', () => {
  expect(valueText('gender', 'other')).toBe('Other');
  expect(valueText('note', 'other')).toBe('other');
});

test('the mark of a role is told in words, and so are both its values', () => {
  expect(fieldText('isRole')).toBe('A role, not one person');
  expect([false, true].map((value) => valueText('isRole', value))).toEqual(['No', 'Yes']);
});

test('a field and a value the page has no words for are told as they are', () => {
  expect(fieldText('forbidden')).toBe('forbidden');
  expect(valueText('forbidden', ['one', 'two'])).toBe('one,two');
});

test.each([
  [1, 'Встречается в 1 строке'],
  [3, 'Встречается в 3 строках'],
  [11, 'Встречается в 11 строках'],
  [21, 'Встречается в 21 строке'],
])('%i lines are told in the plural of the language', (lines, told) => {
  setLocale('ru');

  expect(touchedText(lines)).toBe(told);
});
