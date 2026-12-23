// @vitest-environment happy-dom
import { beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { afterText, fieldText, touchedText, valueText } from '../../tools/fact-text/index.ts';
import { isInScript } from '../languages/is-in-script.ts';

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

test('the kind of a term and the person of a narration are told in words', () => {
  expect(valueText('termKind', 'person')).toBe('Person');
  expect(valueText('person', 'first')).toBe('First person');
  expect(valueText('note', 'person')).toBe('person');
});

test('a character is told by the name of his card, once, and by its id when it has none', () => {
  const names = new Map([['a', 'Name']]);
  const bearers = [
    { characterId: 'a', firstSceneId: 's1', lastSceneId: 's2' },
    { characterId: 'a', firstSceneId: 's4', lastSceneId: 's5' },
    { characterId: 'b' },
  ];

  expect(valueText('bearers', bearers, names)).toBe('Name, b');
  expect(valueText('bearers', [], names)).toBe('Empty');
  expect(valueText('characterId', 'a', names)).toBe('Name');
});

test('a human who names no character says that it is none of them', () => {
  expect(valueText('characterId', null)).toBe('Empty');
  expect(afterText('characterId', null)).toBe('Not one of the characters');
  expect(afterText('bearers', [])).toBe('Not one of the characters');
  expect(afterText('note', null)).toBe('Empty');
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every field and value is told in its script',
  (language) => {
    setLocale(language);
    const fields = ['termKind', 'bearers', 'forms.male', 'forms.female', 'forms.other'];
    const texts = [...fields, 'person', 'characterId'].map(fieldText);
    for (const kind of ['person', 'place', 'item', 'ability', 'organization', 'other']) {
      texts.push(valueText('termKind', kind));
    }
    for (const person of ['first', 'second', 'third']) {
      texts.push(valueText('person', person));
    }
    texts.push(afterText('characterId', null), touchedText(2, 'narrator'));

    for (const text of texts) {
      expect(isInScript(language, text), text).toBe(true);
    }
  },
);

test('the lines of a scene somebody narrates are told as its narration', () => {
  expect([1, 3].map((lines) => touchedText(lines, 'narrator'))).toEqual([
    '1 line of narration',
    '3 lines of narration',
  ]);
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
