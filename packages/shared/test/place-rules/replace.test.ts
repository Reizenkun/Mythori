import { describe, expect, test } from 'vitest';
import { placeRuleIssues } from '../../src/place-rules/check.ts';
import { withPlaceReplacements } from '../../src/place-rules/replace.ts';
import type { PlacedText, PlaceReplacement } from '../../src/types/project/place-rules.ts';
import type { PlaceRules } from '../../src/types/projects.ts';

function placed(text: string, tokens: string[] = []): PlacedText {
  return { text, kind: 'choice', tokens };
}

const COMMA: PlaceReplacement = { character: ',', replacement: '，', where: 'anywhere' };
const FIRST_SEVEN: PlaceReplacement = { character: '7', replacement: '７', where: 'first' };

describe('withPlaceReplacements', () => {
  test.each<[string, PlaceRules]>([
    ['nobody established replacements', {}],
    ['the place has none', { replacements: [] }],
    ['none fits', { replacements: [{ ...COMMA, character: ';' }] }],
  ])('gives the text as it is when %s', (_, rules) => {
    expect(withPlaceReplacements(placed('7, <b>8'), rules)).toEqual({
      text: '7, <b>8',
      changes: [],
    });
  });

  test.each<[string, PlacedText, PlaceReplacement[], string, PlaceReplacement[]]>([
    ['every occurrence', placed('a,b,,'), [COMMA], 'a，b，，', [COMMA, COMMA, COMMA]],
    ['the first character alone', placed('77 a7'), [FIRST_SEVEN], '７7 a7', [FIRST_SEVEN]],
    [
      'nothing at the start of what follows a token',
      placed('<b>7', ['<b>']),
      [FIRST_SEVEN],
      '<b>7',
      [],
    ],
    ['nothing inside a token', placed('<a,b>,', ['<a,b>']), [COMMA], '<a,b>，', [COMMA]],
    [
      'a character of two halves',
      placed('a𠀋'),
      [{ character: '𠀋', replacement: 'b', where: 'anywhere' }],
      'ab',
      [{ character: '𠀋', replacement: 'b', where: 'anywhere' }],
    ],
    [
      'by the first of two entries for one character',
      placed(',,'),
      [COMMA, { ...COMMA, replacement: ';' }],
      '，，',
      [COMMA, COMMA],
    ],
    [
      'by a later entry where the first does not fit',
      placed(',,'),
      [{ character: ',', replacement: ';', where: 'first' }, COMMA],
      ';，',
      [{ character: ',', replacement: ';', where: 'first' }, COMMA],
    ],
    [
      'a character once, though its replacement has an entry of its own',
      placed('ab'),
      [
        { character: 'a', replacement: 'b', where: 'anywhere' },
        { character: 'b', replacement: 'c', where: 'anywhere' },
      ],
      'bc',
      [
        { character: 'a', replacement: 'b', where: 'anywhere' },
        { character: 'b', replacement: 'c', where: 'anywhere' },
      ],
    ],
    [
      'two characters, told in the order of the text',
      placed('7,'),
      [COMMA, FIRST_SEVEN],
      '７，',
      [FIRST_SEVEN, COMMA],
    ],
    ['nothing in an empty text', placed(''), [COMMA, FIRST_SEVEN], '', []],
  ])('replaces %s', (_, text, replacements, replaced, changes) => {
    expect(withPlaceReplacements(text, { replacements })).toEqual({ text: replaced, changes });
  });

  test('leaves no issue of a character it replaced, and no other one mended', () => {
    const rules: PlaceRules = {
      forbiddenCharacters: [',', '#'],
      leadingDigitMeaning: 'seconds until the menu closes',
      replacements: [COMMA, FIRST_SEVEN],
    };
    const before = placed('7 days, #');
    const after = { ...before, text: withPlaceReplacements(before, rules).text };

    expect(placeRuleIssues(before, rules).map((issue) => issue.code)).toEqual([
      'place.forbidden_character',
      'place.forbidden_character',
      'place.leading_digit',
    ]);
    expect(placeRuleIssues(after, rules)).toEqual([
      { code: 'place.forbidden_character', character: '#' },
    ]);
  });
});
