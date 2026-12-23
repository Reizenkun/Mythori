import type { PlaceRules } from '@mythori/shared/types/projects.ts';
import { expect, test } from 'vitest';
import { countPlaceRules } from '../../tools/rule-counts.ts';
import type { PlacedTranslation, PlaceOfProject, PlaceRuleCounts } from '../../types/lines.ts';

function place(name: string, rules: PlaceRules = {}): PlaceOfProject {
  return { id: `id of ${name}`, name, rules, lineBreak: null };
}

/** A translated option of the place, or of no place. */
function text(ofPlace: string | null, translation: string, language = 'ru'): PlacedTranslation {
  return {
    lineId: translation,
    language,
    placeId: ofPlace === null ? null : `id of ${ofPlace}`,
    placed: { text: translation, kind: 'choice', tokens: ['<b>'] },
  };
}

/** The counts of a place nobody gave rules to and no line stands in. */
const NOTHING = {
  lines: 0,
  byCode: {},
  replaced: 0,
  left: 0,
  glyphLimit: undefined,
  unchecked: [],
} satisfies Omit<PlaceRuleCounts, 'place' | 'language'>;

test('counts the lines that break each rule, those code would change and those left after it', () => {
  const menu = place('menu', {
    forbiddenCharacters: [',', '#'],
    leadingDigitMeaning: 'seconds until the menu closes',
    capacity: { perMessage: { glyphs: 6 } },
    replacements: [
      { character: ',', replacement: '，', where: 'anywhere' },
      { character: '7', replacement: '７', where: 'first' },
    ],
  });
  const texts = [
    text('menu', 'open'),
    text('menu', 'a, b, #'),
    text('menu', '7, a'),
    text('menu', '<b>7'),
    text('menu', '#'),
    text('menu', 'seven 7'),
  ];
  expect(countPlaceRules([menu], texts)).toEqual([
    {
      place: 'menu',
      language: 'ru',
      lines: 6,
      byCode: {
        // One line holds two such characters, and it is one line.
        'place.forbidden_character': 3,
        'place.leading_digit': 1,
        'place.over_capacity': 2,
      },
      replaced: 2,
      left: 3,
      glyphLimit: 6,
      unchecked: [],
    },
  ]);
});

test('tells a rule no line breaks from one the place does not have', () => {
  const talk = place('talk', {
    forbiddenCharacters: ['#'],
    forbiddenFirstCharacters: [],
    capacity: { perMessage: { glyphs: null, bytes: 60 } },
    joinRule: 'a space',
  });
  expect(countPlaceRules([talk], [text('talk', 'open')])).toEqual([
    {
      ...NOTHING,
      place: 'talk',
      language: 'ru',
      lines: 1,
      byCode: { 'place.forbidden_character': 0 },
      glyphLimit: null,
      unchecked: ['capacity.perMessage.bytes', 'joinRule'],
    },
  ]);
});

test('counts each language by itself, a place with no line in it too, and the lines of no place last', () => {
  const places = [place('talk'), place('menu', { capacity: { perMessage: { glyphs: 3 } } })];
  const texts = [
    text(null, 'a text longer than the menu takes'),
    text('menu', 'open'),
    text('talk', 'hello', 'ko'),
    text('talk', 'good day', 'ko'),
  ];
  const ofMenu = { place: 'menu', glyphLimit: 3 };
  expect(countPlaceRules(places, texts)).toEqual([
    { ...NOTHING, language: 'ko', place: 'talk', lines: 2 },
    { ...NOTHING, language: 'ko', ...ofMenu, byCode: { 'place.over_capacity': 0 } },
    { ...NOTHING, language: 'ru', place: 'talk' },
    {
      ...NOTHING,
      language: 'ru',
      ...ofMenu,
      lines: 1,
      byCode: { 'place.over_capacity': 1 },
      left: 1,
    },
    { ...NOTHING, language: 'ru', place: null, lines: 1 },
  ]);
});

test('counts nothing in a project with no translation', () => {
  expect(countPlaceRules([place('talk')], [])).toEqual([]);
});
