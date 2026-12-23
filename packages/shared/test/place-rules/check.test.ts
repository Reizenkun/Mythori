import { describe, expect, test } from 'vitest';
import {
  checkedCodes,
  glyphLimit,
  placeRuleIssues,
  uncheckedRules,
} from '../../src/place-rules/check.ts';
import type { PlacedText, PlaceRuleIssue } from '../../src/types/project/place-rules.ts';
import type { PlaceRules } from '../../src/types/projects.ts';

function placed(text: string, more: Partial<PlacedText> = {}): PlacedText {
  return { text, kind: 'dialogue', tokens: [], ...more };
}

const TIMER = 'seconds until the menu closes';

/** Every rule a check reads, and a text of a name that breaks all of them. */
const ALL_RULES: PlaceRules = {
  forbiddenCharacters: ['#', '~'],
  forbiddenFirstCharacters: ['7'],
  leadingDigitMeaning: TIMER,
  nameMayHoldSpace: false,
  capacity: { perMessage: { glyphs: 5 } },
};
const BREAKS_ALL = placed('7 ~a#~', { kind: 'name' });

/** Every such rule told to be absent. */
const NO_SUCH_RULES: PlaceRules = {
  forbiddenCharacters: [],
  forbiddenFirstCharacters: [],
  leadingDigitMeaning: null,
  nameMayHoldSpace: true,
  capacity: { perMessage: { glyphs: null } },
};

const UNREAD_RULES: PlaceRules = {
  capacity: { perMessage: { bytes: 1 }, perLogRecord: { glyphs: 1 } },
  joinRule: 'a space',
};

const codeOf = (issue: PlaceRuleIssue) => issue.code;

describe('placeRuleIssues', () => {
  test('names all that a text breaks, in one order', () => {
    expect(placeRuleIssues(BREAKS_ALL, ALL_RULES)).toEqual([
      { code: 'place.forbidden_character', character: '~' },
      { code: 'place.forbidden_character', character: '#' },
      { code: 'place.forbidden_first_character', character: '7' },
      { code: 'place.leading_digit', meaning: TIMER },
      { code: 'place.name_space' },
      { code: 'place.over_capacity', glyphs: 6, limit: 5 },
    ]);
  });

  test.each<[string, PlaceRules]>([
    ['no rule is established', {}],
    ['the engine has no such rule', NO_SUCH_RULES],
    ['no measure of a capacity is established', { capacity: { perMessage: {} } }],
    ['the rules are ones no check reads', UNREAD_RULES],
  ])('names nothing when %s', (_, rules) => {
    expect(placeRuleIssues(BREAKS_ALL, rules)).toEqual([]);
  });

  test.each<[string, PlacedText, PlaceRules, PlaceRuleIssue[]]>([
    [
      'a forbidden character once, however often it stands',
      placed('a#b#'),
      { forbiddenCharacters: ['#', '#'] },
      [{ code: 'place.forbidden_character', character: '#' }],
    ],
    [
      'a forbidden character of two halves',
      placed('a𠀋'),
      { forbiddenCharacters: ['𠀋'] },
      [{ code: 'place.forbidden_character', character: '𠀋' }],
    ],
    [
      'no character that shares a half with a forbidden one',
      placed('a𠀌'),
      { forbiddenCharacters: ['𠀋'] },
      [],
    ],
    [
      'no forbidden character inside a token',
      placed('a<#>b', { tokens: ['<#>'] }),
      { forbiddenCharacters: ['#', '<'] },
      [],
    ],
    [
      'a forbidden character beside a token that holds it',
      placed('<#>#', { tokens: ['<#>'] }),
      { forbiddenCharacters: ['#'] },
      [{ code: 'place.forbidden_character', character: '#' }],
    ],
    [
      'a first character of two halves',
      placed('𠀋a'),
      { forbiddenFirstCharacters: ['𠀋'] },
      [{ code: 'place.forbidden_first_character', character: '𠀋' }],
    ],
    [
      'no forbidden first character further on',
      placed('a@'),
      { forbiddenFirstCharacters: ['@'] },
      [],
    ],
    [
      'no first character after a token at the start',
      placed('<b>@', { tokens: ['<b>'] }),
      { forbiddenFirstCharacters: ['@', '<'] },
      [],
    ],
    [
      'no digit after a token at the start',
      placed('<b>7', { tokens: ['<b>'] }),
      { leadingDigitMeaning: TIMER },
      [],
    ],
    ['no digit further on', placed('a7'), { leadingDigitMeaning: TIMER }, []],
    ['no full-width digit', placed('７ days'), { leadingDigitMeaning: TIMER }, []],
    [
      'no space in a line that is no name',
      placed('Good day', { kind: 'narration' }),
      { nameMayHoldSpace: false },
      [],
    ],
    [
      'no space inside a token of a name',
      placed('Anna<color red>', { kind: 'name', tokens: ['<color red>'] }),
      { nameMayHoldSpace: false },
      [],
    ],
    [
      'no wide space in a name',
      placed('Anna\u3000Lee', { kind: 'name' }),
      { nameMayHoldSpace: false },
      [],
    ],
    [
      'no text of exactly the capacity',
      placed('12345'),
      { capacity: { perMessage: { glyphs: 5 } } },
      [],
    ],
    [
      'a text one glyph over the capacity',
      placed('123456'),
      { capacity: { perMessage: { glyphs: 5 } } },
      [{ code: 'place.over_capacity', glyphs: 6, limit: 5 }],
    ],
    [
      'no text that only its tokens take over the capacity',
      placed('<b>123</b>\n45', { tokens: ['<b>', '</b>', '\n'] }),
      { capacity: { perMessage: { glyphs: 5 } } },
      [],
    ],
    ['nothing in an empty text', placed('', { kind: 'name' }), ALL_RULES, []],
    [
      'the length and the space of a blank text',
      placed('      ', { kind: 'name' }),
      ALL_RULES,
      [{ code: 'place.name_space' }, { code: 'place.over_capacity', glyphs: 6, limit: 5 }],
    ],
  ])('names %s', (_, text, rules, issues) => {
    expect(placeRuleIssues(text, rules)).toEqual(issues);
  });

  test.each(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])(
    'names %s at the start',
    (digit) => {
      expect(placeRuleIssues(placed(`${digit}a`), { leadingDigitMeaning: TIMER })).toEqual([
        { code: 'place.leading_digit', meaning: TIMER },
      ]);
    },
  );
});

describe('glyphLimit', () => {
  test.each<[string, PlaceRules, number | null | undefined]>([
    ['the number', { capacity: { perMessage: { glyphs: 30 } } }, 30],
    ['null when there is no limit', { capacity: { perMessage: { glyphs: null } } }, null],
    ['undefined when no rule is established', {}, undefined],
    [
      'undefined when only another capacity is established',
      { capacity: { perMessage: { bytes: 60 }, perLogRecord: { glyphs: 30 } } },
      undefined,
    ],
  ])('gives %s', (_, rules, limit) => {
    expect(glyphLimit(rules)).toBe(limit);
  });
});

describe('checkedCodes', () => {
  test('gives the code of every issue a text can have under the rules', () => {
    const codes = checkedCodes(ALL_RULES);
    expect(codes).toEqual([...new Set(placeRuleIssues(BREAKS_ALL, ALL_RULES).map(codeOf))]);
    expect(codes).toHaveLength(5);
  });

  test.each<[string, PlaceRules]>([
    ['no rule is established', {}],
    ['the engine has no such rule', NO_SUCH_RULES],
    ['the rules are ones no check reads', UNREAD_RULES],
  ])('gives none when %s', (_, rules) => {
    expect(checkedCodes(rules)).toEqual([]);
  });
});

describe('uncheckedRules', () => {
  test('lists every rule that is given and not checked', () => {
    const rules: PlaceRules = {
      ...ALL_RULES,
      capacity: { perMessage: { glyphs: 5, bytes: 10 }, perLogRecord: { glyphs: 20, bytes: 40 } },
      joinRule: 'a space',
    };
    expect(uncheckedRules(rules)).toEqual([
      'capacity.perMessage.bytes',
      'capacity.perLogRecord.glyphs',
      'capacity.perLogRecord.bytes',
      'joinRule',
    ]);
  });

  test.each<[string, PlaceRules]>([
    ['no rule is established', {}],
    ['only rules a check reads are given', ALL_RULES],
    [
      'the engine has none of them',
      {
        capacity: { perMessage: { bytes: null }, perLogRecord: { glyphs: null, bytes: null } },
        joinRule: null,
      },
    ],
  ])('lists nothing when %s', (_, rules) => {
    expect(uncheckedRules(rules)).toEqual([]);
  });
});
