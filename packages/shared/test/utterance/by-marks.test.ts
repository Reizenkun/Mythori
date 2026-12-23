import { describe, expect, test } from 'vitest';
import type { MarkedLine } from '../../src/types/utterance/utterance.ts';
import { UTTERANCE_PARTS_MAX, utterancesByMarks } from '../../src/utterance/by-marks.ts';

const said = (source: string, speaker: string | null = 'Aki', kind = 'dialogue'): MarkedLine => ({
  kind,
  speaker,
  source,
});
const found = (...lines: (string | MarkedLine)[]) =>
  utterancesByMarks(lines.map((line) => (typeof line === 'string' ? said(line) : line)));

describe('a reply cut into several lines', () => {
  test('is a line that leaves its mark open and the next one that closes it', () => {
    expect(found('「もう行くね。', 'また明日」')).toEqual([[0, 1]]);
    expect(found('「おはよう」', '「傘は', '持った？」', '「うん」')).toEqual([[1, 2]]);
  });

  test('has parts in the middle that hold no mark', () => {
    expect(found('「傘を', '持って', 'きたよ」')).toEqual([[0, 1, 2]]);
  });

  test('may hold another pair whole in one of its parts, or cut across them', () => {
    expect(found('「彼は『来る』と', '言って、『帰る』とも言った」')).toEqual([[0, 1]]);
    expect(found('「彼は『来る', 'かも』と', '言った」')).toEqual([[0, 1, 2]]);
  });

  test('is told by round brackets too', () => {
    expect(found('（雨、', '止まないな）')).toEqual([[0, 1]]);
    expect(found('(The rain', 'will not stop.)')).toEqual([[0, 1]]);
  });

  test('is told by the quotes of any language', () => {
    expect(found('«Я думала,', 'дождь уже кончился».')).toEqual([[0, 1]]);
    expect(found('« Je pensais', 'qu’il pleuvait. »')).toEqual([[0, 1]]);
    expect(found('„Ich dachte,', 'es regnet.“', '„Nein“')).toEqual([[0, 1]]);
    expect(found('„Myślałam,', 'że pada.”', '„Nie”')).toEqual([[0, 1]]);
    expect(found('“I thought', 'the sailors’ boots', 'were dry.”')).toEqual([[0, 1, 2]]);
  });

  test('is told apart from the next one where the closing quote of one language opens in another', () => {
    expect(found('»Jeg troede,', 'det regnede.«', '»Nej,', 'slet ikke.«')).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  test('stands beside another one', () => {
    expect(found('「もう', '行くね」', '「また', '明日ね」')).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  test('has no more parts than the longest', () => {
    const cut = (parts: number) => ['「あ', ...Array<string>(parts - 2).fill('い'), 'う」'];
    expect(found(...cut(UTTERANCE_PARTS_MAX))).toEqual([[0, 1, 2, 3, 4, 5]]);
    expect(found(...cut(UTTERANCE_PARTS_MAX + 1))).toEqual([]);
  });
});

describe('no cut reply', () => {
  test('a whole reply', () => {
    expect(found('「もう行くね」', '「また明日」')).toEqual([]);
    expect(found('Nobody told me that', 'the harbour would freeze.')).toEqual([]);
  });

  test('a mark left open before a whole reply, or before another one left open', () => {
    expect(found('「もう行くね', '「また明日」', '」')).toEqual([]);
    expect(found('「もう行くね', '「また', '明日」')).toEqual([[1, 2]]);
  });

  test('a line of another speaker between the two', () => {
    expect(found('「もう行くね', said('うん', 'Mei'), 'また明日」')).toEqual([]);
    expect(found('「もう行くね', said('うん', null), 'また明日」')).toEqual([]);
  });

  test('a line of another kind between the two', () => {
    expect(found('「もう行くね', said('雨だった。', 'Aki', 'narration'), 'また明日」')).toEqual([]);
  });

  test('straight quotes: the half of a pair does not tell whether it opens', () => {
    expect(found('"I thought', 'it was raining."')).toEqual([]);
  });

  test('a closing mark that no line before it opened', () => {
    expect(found('もう行くね', 'また明日」')).toEqual([]);
    expect(found('行くね」と「また', '明日」')).toEqual([]);
  });

  test('a mark left open at the end of the scene, and a scene with no line', () => {
    expect(found('「もう行くね')).toEqual([]);
    expect(found()).toEqual([]);
  });
});

test('very long runs of marks, and many marks never closed, are read in one pass', () => {
  for (const run of ['「', '」', '「」', '«', '»', '„“', '” ', '(', ' '])
    expect(found(`「${run.repeat(100_000)}`, `${run.repeat(100_000)}」`).length).toBeLessThan(2);
  const lines = Array.from({ length: 40_000 }, (_, at) => said(at % 7 === 0 ? '「（«あ' : 'い'));
  expect(utterancesByMarks(lines)).toEqual([]);
});
