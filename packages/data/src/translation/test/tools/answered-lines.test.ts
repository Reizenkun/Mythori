import { TRANSLATION_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import { describe, expect, test } from 'vitest';
import { answeredLines } from '../../tools/answered-lines.ts';
import type { AskedLine } from '../../types/translation.ts';

function anAsked(n: number): AskedLine {
  return {
    n,
    lineId: `line-${n}`,
    position: n - 1,
    expected: { seq: null, sourceRevision: 1 },
  };
}

const first = anAsked(1);
const second = anAsked(2);

describe('answeredLines', () => {
  test('gives each line its text by the number, in the order asked', () => {
    const items = [
      { n: 2, text: 'Two' },
      { n: 1, text: 'One' },
    ];
    expect(answeredLines([first, second], items)).toEqual({
      texts: [
        { line: first, text: 'One' },
        { line: second, text: 'Two' },
      ],
      missed: [],
    });
  });

  test('keeps the spaces and the line breaks of a text', () => {
    const text = ' One\n two ';
    expect(answeredLines([first], [{ n: 1, text }]).texts).toEqual([{ line: first, text }]);
  });

  test('misses a line the answer leaves out', () => {
    expect(answeredLines([first, second], [{ n: 2, text: 'Two' }])).toEqual({
      texts: [{ line: second, text: 'Two' }],
      missed: [first],
    });
  });

  test('takes the last text of a number given twice', () => {
    const items = [
      { n: 1, text: 'Draft' },
      { n: 1, text: 'Final' },
    ];
    expect(answeredLines([first], items)).toEqual({
      texts: [{ line: first, text: 'Final' }],
      missed: [],
    });
  });

  test('passes over a number nobody asked for', () => {
    const items = [
      { n: 1, text: 'One' },
      { n: 3, text: 'Three' },
    ];
    expect(answeredLines([first], items)).toEqual({
      texts: [{ line: first, text: 'One' }],
      missed: [],
    });
  });

  test.each([
    ['empty', ''],
    ['blank', ' \n\t'],
    ['with a null character', 'One\u0000'],
    ['with a lone half of a surrogate pair', 'One\ud83d'],
    ['too long', 'a'.repeat(TRANSLATION_MAX_CHARACTERS + 1)],
  ])('misses a line whose text is %s', (_, text) => {
    expect(answeredLines([first], [{ n: 1, text }])).toEqual({ texts: [], missed: [first] });
  });
});
