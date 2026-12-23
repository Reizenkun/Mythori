import { describe, expect, test } from 'vitest';
import {
  bearer,
  FACT_TEXT_MAX_CHARACTERS,
  factName,
  factText,
  termForms,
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

describe('termForms', () => {
  test('takes a form of each gender, null for one to take away, and none at all', () => {
    for (const forms of [{ male: 'lord', female: 'lady', other: null }, { female: 'lady' }, {}]) {
      expect(termForms.parse(forms)).toEqual(forms);
    }
  });

  test.each([
    ['a gender no form is kept for', { not_shown: 'lady' }],
    ['a blank form', { female: ' ' }],
    ['a form longer than a text of a fact', { female: 'm'.repeat(FACT_TEXT_MAX_CHARACTERS + 1) }],
  ])('refuses %s', (_, forms) => {
    expect(termForms.safeParse(forms).success).toBe(false);
  });
});

describe('bearer', () => {
  const characterId = '01938d5e-0000-7000-8000-000000000001';
  const firstSceneId = '01938d5e-0000-7000-8000-000000000002';
  const lastSceneId = '01938d5e-0000-7000-8000-000000000003';

  test('takes a character of the whole game, and one of a stretch of scenes', () => {
    for (const given of [{ characterId }, { characterId, firstSceneId, lastSceneId }]) {
      expect(bearer.parse(given)).toEqual(given);
    }
  });

  test.each([
    ['a stretch with no last scene', { characterId, firstSceneId }],
    ['a stretch with no first scene', { characterId, lastSceneId }],
    ['a stretch of no character', { firstSceneId, lastSceneId }],
    ['an id that is none', { characterId: 'character' }],
    ['a field it does not know', { characterId, sceneId: firstSceneId }],
  ])('refuses %s', (_, given) => {
    expect(bearer.safeParse(given).success).toBe(false);
  });
});
