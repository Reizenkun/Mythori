import type { PlaceRuleCounts } from '@mythori/data/lines/index.ts';
import { expect, test } from 'vitest';
import { rulesText } from '../../src/tools/rules-text.ts';

function countsOf(change: Partial<PlaceRuleCounts>): PlaceRuleCounts {
  return {
    place: 'talk',
    language: 'ru',
    lines: 1200,
    byCode: {},
    replaced: 0,
    left: 0,
    glyphLimit: undefined,
    unchecked: [],
    ...change,
  };
}

test.each([
  ['game_extraction', 'not measured'],
  ['developer_files', 'not set'],
] as const)('says of a capacity nobody knows in a project of %s that it is %s', (kind, words) => {
  expect(rulesText(kind, [countsOf({}), countsOf({ place: null, lines: 3 })])).toBe(
    [
      'Place "talk", ru: 1,200 translated lines',
      `   capacity: ${words}, lines 1,200`,
      'Lines without a place, ru: 3 translated lines',
      `   capacity: ${words}, lines 3`,
    ].join('\n'),
  );
});

test('says how many lines break each rule of a place, and what of them code would change', () => {
  const counts = countsOf({
    byCode: {
      'place.forbidden_character': 12,
      'place.forbidden_first_character': 0,
      'place.leading_digit': 5,
      'place.name_space': 1,
      'place.over_capacity': 1100,
    },
    replaced: 17,
    left: 1101,
    glyphLimit: 30,
    unchecked: ['capacity.perMessage.bytes', 'joinRule'],
  });
  expect(rulesText('game_extraction', [counts])).toBe(
    [
      'Place "talk", ru: 1,200 translated lines',
      '   capacity: 30 glyphs',
      '   lines with a forbidden character: 12',
      '   lines with a character forbidden at the start: 0',
      '   lines with a digit at the start: 5',
      '   lines of a name with a space: 1',
      '   lines over the capacity: 1,100',
      '   lines the replacements would change: 17; lines that would still break a rule: 1,101',
      '   given, and not checked yet: the capacity in bytes, how the parts of an utterance are joined',
    ].join('\n'),
  );
});

test('says that a place has no limit', () => {
  expect(rulesText('developer_files', [countsOf({ glyphLimit: null })])).toBe(
    'Place "talk", ru: 1,200 translated lines\n   capacity: no limit',
  );
});

test('says that there is nothing to count in a project with no translation', () => {
  expect(rulesText('game_extraction', [])).toBe(
    'The project has no translated line to count by them.',
  );
});
