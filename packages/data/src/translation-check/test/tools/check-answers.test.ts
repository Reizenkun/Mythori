import { CHECK_NOTE_LIMIT } from '@mythori/shared/schemas/project/translation-check.ts';
import { describe, expect, test } from 'vitest';
import { confirmsOf, marksOf, textsOf } from '../../tools/check-answers.ts';

const asked = [
  { n: 4, lineId: 'line d', seq: 2, sourceRevision: 1 },
  { n: 6, lineId: 'line f', seq: 1, sourceRevision: 3 },
];
const wrongGender = { kind: 'fact', problem: 'Орвин is a man.', hint: 'Use «пришёл».' } as const;
const wrongEnding = {
  kind: 'language',
  problem: '„Häuse“ is no word.',
  hint: '„Häuser“.',
} as const;

describe('the marks taken of an answer', () => {
  test('carry the line and the versions of it the model read, several on one line too', () => {
    const issues = [
      { n: 6, ...wrongGender },
      { n: 4, ...wrongEnding },
      { n: 6, ...wrongEnding },
    ];
    const [four, six] = [
      { lineId: 'line d', seq: 2, sourceRevision: 1 },
      { lineId: 'line f', seq: 1, sourceRevision: 3 },
    ];
    expect(marksOf(asked, issues)).toEqual([
      { ...six, ...wrongGender },
      { ...four, ...wrongEnding },
      { ...six, ...wrongEnding },
    ]);
  });

  test('leave out a line nobody asked about, and a mark that does not say what is wrong', () => {
    const issues = [
      { n: 5, ...wrongGender },
      { n: 4, ...wrongGender, problem: ' \n' },
    ];
    expect(marksOf(asked, issues)).toEqual([]);
  });

  test('are kept without a hint, and cut where they are too long, no character in half', () => {
    const long = '𠮷'.repeat(CHECK_NOTE_LIMIT);
    const issues = [
      { n: 4, ...wrongGender, hint: '' },
      { n: 6, kind: 'meaning' as const, problem: `${long}!`, hint: `${long}?` },
    ];
    const told = marksOf(asked, issues).map(({ problem, hint }) => ({ problem, hint }));
    expect(told).toEqual([
      { problem: wrongGender.problem, hint: '' },
      { problem: long, hint: long },
    ]);
  });
});

/** The items of an answer written as `1:A 2:B`: a number and its text. */
function itemsOf(row: string) {
  return [...row.matchAll(/(\d+):(\S+)/g)].map(([, n, text = '']) => ({ n: Number(n), text }));
}

describe('the texts taken of an answer', () => {
  test.each([
    ['one for each line', [1, 2], '1:A 2:B', '1:A 2:B', []],
    ['none for a line left out', [1, 2, 3], '1:A 3:C', '1:A 3:C', []],
    ['none of a line nobody asked for, whatever it says', [1, 6], '1:A 5:B 5:C 6:D', '1:A 6:D', []],
    ['the same text given twice moves none', [1, 2], '1:A 1:A 2:C', '1:A 2:C', []],
    ['none from a line with two texts on', [1, 2], '1:A 1:B 2:C', '', [1, 2]],
    ['those before a last line with two texts', [1, 2, 4], '1:A 2:B 4:C 4:D', '1:A 2:B', [4]],
    ['a line left out after two texts slipped too', [1, 2, 4], '1:A 2:B 2:C', '1:A', [2, 4]],
  ])('%s', (_, asked, given, taken, slipped) => {
    const texts = new Map(itemsOf(taken).map(({ n, text }) => [n, text]));
    expect(textsOf(asked, itemsOf(given))).toEqual({ texts, slipped: new Set(slipped) });
  });
});

test('a new text meets its notes when every word of the answer on it says so', () => {
  const results = [
    { n: 1, met: true },
    { n: 2, met: false },
    { n: 3, met: true },
    { n: 3, met: false },
    { n: 5, met: true },
    { n: 6, met: false },
    { n: 5, met: true },
    { n: 6, met: false },
    { n: 9, met: true },
  ];
  expect(confirmsOf([1, 2, 3, 4, 5, 6], results)).toEqual({
    met: new Set([1, 5]),
    unmet: new Set([2, 6]),
    unanswered: new Map([
      [3, 'conflict'],
      [4, 'no_answer'],
    ]),
  });
});
