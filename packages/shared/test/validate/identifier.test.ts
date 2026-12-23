import { describe, expect, test } from 'vitest';
import { isIdentifier } from '../../src/validate/identifier.ts';

// One game's tables held `doorX` and `roomSceneID` 917 times, and the user saw the translator take a file's ending for text.
test('a word in camelCase and a name that opens with a dot are keys; other single words stay text', () => {
  for (const key of [
    'doorX',
    'roomSceneID',
    'lampBegin',
    'playerDoorX',
    'door1X',
    'bgID',
    '.globalsave',
    '.slotdata',
    ' .sav ',
  ])
    expect(isIdentifier(key)).toBe(true);
  for (const text of [
    'Yes',
    'OK',
    'HP',
    'Daigo',
    'McDonald',
    'DeLuca',
    'x10',
    's32',
    'anchor',
    '.',
    '...',
    '.5',
    '...Yeah',
    '<player>',
    '???',
  ])
    expect(isIdentifier(text)).toBe(false);
});

test('a unit or a brand that opens with one small letter is text the player reads, not a key', () => {
  for (const text of ['dB', 'kW', 'pH', 'mAh', 'kHz', 'iPhone', 'eBay', 'eShop'])
    expect([text, isIdentifier(text)]).toEqual([text, false]);
});

test('keys and file paths are no text; words with slashes, dates and sentences are', () => {
  for (const key of [
    'img_2046',
    'stat_DEF',
    'lamp_07',
    'data/picture/door_img_2045/img_2046',
    'data/type/Karla-Bold.ttf',
    'fonts/a.ttf',
    ' data/room/cellar_01/floor ',
  ]) {
    expect(isIdentifier(key)).toBe(true);
  }
  for (const text of [
    'Lift/Drop',
    'Aim/Dodge',
    'and/or',
    'N/A',
    '1/2',
    'DD/MM/20YY',
    '12/25/2026',
    'Up/Down/Left',
    'research/farms',
    'Hold L/R to look around.',
    'Takeda',
  ]) {
    expect(isIdentifier(text)).toBe(false);
  }
});

test('numbers with decimals across a slash are no file path', () => {
  for (const text of ['3.14/2.71', '1/12.50', '0.50/1.00'])
    expect([text, isIdentifier(text)]).toEqual([text, false]);
  for (const key of ['sound/tune07.mp3', 'data/model.3ds'])
    expect([key, isIdentifier(key)]).toEqual([key, true]);
});

describe('keys the game looks things up by', () => {
  test('words joined by underscores without a space are keys; sentences, single words and other names are not', () => {
    for (const key of ['img_2046', 'stat_DEF', 'lamp_07', 'widget_shader', ' box_0030 '])
      expect([key, isIdentifier(key)]).toEqual([key, true]);
    for (const text of [
      'Save complete',
      'Hello',
      'HP',
      'well-known',
      'img 2046',
      '_hidden',
      'Привет_мир',
      'a_b c',
      '「ここだ」',
      'v1.2_final.png',
    ]) {
      expect([text, isIdentifier(text)]).toEqual([text, false]);
    }
  });
});
