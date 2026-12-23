import { expect, test } from 'vitest';
import { tagEnd } from '../../src/typography/characters.ts';

test.each([
  ['<b>Да', 3],
  ['[color=red]Да', 11],
  ['⟦1⟧', 3],
  ['{br}', 4],
  ['Да<b>', null],
  ['<b Да', null],
  ['<<b>', null],
  ['', null],
])('where the tag that starts the text ends: %j', (text, end) => {
  expect(tagEnd(text, 0)).toBe(end);
});
