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

  test.each<[answer: string, askedLines: number, kept: number[], missed: number[]]>([
    ['1:A, 2:B, 2:B, 3:C', 4, [1, 2, 3], [4]],
    ['1:A, 2:B, 2:B, 2:B, 3:C, 4:D', 4, [1, 2, 3, 4], []],
    ['1:T1, 2:T2, 2:T3, 3:T4', 4, [1], [2, 3, 4]],
    ['1:A, 1:B, 2:C, 3:D, 4:E', 4, [], [1, 2, 3, 4]],
    ['1:A, 2:B, 3:C, 3:D', 3, [1, 2], [3]],
    ['3:C, 1:A, 2:B, 2:X, 4:D', 4, [1], [2, 3, 4]],
    ['1:A, 2:B, 2:X, 3:C, 4:D, 4:Y', 4, [1], [2, 3, 4]],
    ['1:A, 2:B, 2:, 3:C, 4:D', 4, [1], [2, 3, 4]],
    ['1:A, 2:B, 2:B , 3:C, 4:D', 4, [1], [2, 3, 4]],
    ['1:A, 2:B, 3:C, 4:D, 9:X, 9:Y', 4, [1, 2, 3, 4], []],
  ])('of the answer %s to %i lines keeps %j and misses %j', (answer, askedLines, kept, missed) => {
    const asked = Array.from({ length: askedLines }, (_, index) => anAsked(index + 1));
    const items = answer.split(', ').map((item) => {
      const [n, text = ''] = item.split(':');
      return { n: Number(n), text };
    });
    const answered = answeredLines(asked, items);
    // The first text of a number: a line is kept only when all its texts are the same.
    const textOf = (n: number) => items.find((item) => item.n === n)?.text;
    expect(answered.texts.map(({ line, text }) => [line.n, text])).toEqual(
      kept.map((n) => [n, textOf(n)]),
    );
    expect(answered.missed.map(({ n }) => n)).toEqual(missed);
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
