import { describe, expect, test } from 'vitest';
import {
  cutDefect,
  isCutAcross,
  isOutOfStep,
  unfinished,
} from '../../src/validate/cut-sentence.ts';

// A sentence the game cuts across two lines, and what a translation of one
// line alone does to it. The targets here are German, Russian and Japanese:
// the check reads marks and words, not a language.

const CUT = { first: 'Nobody told me that', second: 'the harbour would freeze this early.' };
const pair = (first: string, second: string, source = CUT) =>
  cutDefect({ source: source.first, text: first }, { source: source.second, text: second });

describe('a sentence cut across two lines', () => {
  test('is one whose first line stops on a word or a comma and whose second goes on in lower case', () => {
    expect(isCutAcross(CUT.first, CUT.second)).toBe(true);
    expect(isCutAcross('When the bell rings,', 'put the kettle on again.')).toBe(true);
    expect(isCutAcross('Nobody told me that.', 'the harbour would freeze.')).toBe(false);
    expect(isCutAcross('Nobody told me that', 'The harbour would freeze.')).toBe(false);
  });

  test('is told in a script without case by the first line alone', () => {
    expect(isCutAcross('地下室は、', 'いつも乾いた薪の匂いがした。')).toBe(true);
    expect(isCutAcross('地下室は静かだった。', '猫が窓を叩く。')).toBe(false);
  });

  test('is not told by a letter of a script without case: a sentence there may end with no mark', () => {
    expect(unfinished('寒くない')).toBe(false);
    expect(isCutAcross('寒くない', '寒くないよ、こんなの')).toBe(false);
    expect(isCutAcross('สวัสดีครับ', 'วันนี้อากาศดี')).toBe(false);
    expect(
      cutDefect(
        { source: '寒くない', text: 'Мне не холодно' },
        { source: '寒くないよ、こんなの', text: 'Мне не холодно, правда' },
      ),
    ).toBeNull();
  });

  test('is one whose first line stops on a word shortened by an apostrophe and whose second goes on in lower case', () => {
    expect(isCutAcross("What kind of soup was she cookin'", 'for the whole crew?')).toBe(true);
    expect(isCutAcross('Old Ben is waitin’', 'and won’t come in.')).toBe(true);
    expect(isCutAcross("The sign only says 'soup'", 'Nobody minds that much.')).toBe(false);
  });

  test('markup at the end of a line says nothing of the sentence', () => {
    expect(unfinished('Nobody told me that</speed>')).toBe(true);
    expect(unfinished('Nobody told me that.</speed>')).toBe(false);
    expect(
      isCutAcross('Nobody told me <strong>that</strong>', '<speed=2>the harbour would freeze.'),
    ).toBe(true);
  });

  test.each(['<b>', '[n]', '⟦1⟧', '⟦1⟧⟦2⟧', ' ⟦1⟧ [n]', '<b> ⟦1⟧ '])(
    'is one with %j where the lines meet, in each writing of a tag',
    (tags) => {
      expect(unfinished(`Nobody told${tags}`)).toBe(true);
      expect(unfinished(`Nobody told me.${tags}`)).toBe(false);
      expect(isCutAcross(`Nobody told${tags}`, 'that the harbour would freeze.')).toBe(true);
      expect(isCutAcross('Nobody told', `${tags}that the harbour would freeze.`)).toBe(true);
      expect(isCutAcross('Nobody told', `${tags}That the harbour would freeze.`)).toBe(false);
    },
  );
});

describe('the translation of a cut sentence', () => {
  test('that goes on across the lines is no defect', () => {
    expect(pair('Mir hat niemand gesagt, dass', 'der Hafen so früh zufriert.')).toBeNull();
    expect(pair('Никто мне не сказал, что', 'гавань замёрзнет так рано.')).toBeNull();
  });

  test('that ends on the first line and goes on in the second is closed', () => {
    expect(pair('Mir hat das niemand gesagt.', 'dass der Hafen so früh zufriert.')).toBe('closed');
    expect(pair('Никто мне не сказал.', 'что гавань замёрзнет так рано.')).toBe('closed');
    expect(pair('Mir hat das niemand gesagt!»', '«dass der Hafen zufriert.')).toBe('closed');
  });

  test('that pauses at the cut where the source goes straight on holds an added ellipsis, and is not closed', () => {
    expect(pair('Mir hat niemand gesagt...', 'dass der Hafen zufriert.')).toBe('ellipsis');
    expect(pair('Никто мне не сказал…»', 'что гавань замёрзнет.')).toBe('ellipsis');
    expect(pair('Никто мне не сказал, что', '«...гавань замёрзнет так рано.')).toBe('ellipsis');
  });

  test('whose ellipsis the source has elsewhere in the sentence is no pause added, unless it holds more of them', () => {
    const source = { first: 'Well... nobody told me that', second: 'the harbour would freeze.' };
    expect(pair('Ну, никто мне не сказал...', 'что гавань замёрзнет.', source)).toBeNull();
    expect(pair('Ну... никто мне не сказал...', 'что гавань замёрзнет.', source)).toBe('ellipsis');
  });

  test('that says the word at the cut on both sides is doubled', () => {
    expect(pair('Mir hat niemand gesagt, dass der', 'der Hafen so früh zufriert.')).toBe('doubled');
    expect(pair('Никто мне не сказал, что', '<strong>что</strong> гавань замёрзнет.')).toBe(
      'doubled',
    );
  });

  test('that says the word at the cut twice where the source does too is no defect', () => {
    const source = { first: 'Quick, hand me the rope', second: 'right now! The rope!' };
    expect(pair('Быстро, подай верёвку', 'верёвку! Скорее верёвку!', source)).toBeNull();
  });

  test("made of two whole sentences is the translator's own cut, not a defect", () => {
    expect(pair('Das hat mir niemand gesagt.', 'Der Hafen ist so früh zugefroren.')).toBeNull();
  });

  test('that says two words in a row on both lines is repeated', () => {
    expect(
      pair('Mir hat niemand gesagt, dass der Hafen zufriert,', 'dass der Hafen zufriert so früh.'),
    ).toBe('repeated');
    expect(
      pair('Никто мне не сказал, что гавань замёрзнет', 'что гавань замёрзнет так рано.'),
    ).toBe('repeated');
  });

  test('that repeats what the source repeats is no defect', () => {
    const source = {
      first: 'over and over she knocked, over and',
      second: 'over and over she called.',
    };
    expect(
      pair('immer und immer klopfte sie, immer und', 'immer und immer rief sie.', source),
    ).toBeNull();
  });

  test('that shares one word away from the cut, or two short ones, is no defect', () => {
    expect(pair('Niemand sagte mir, dass er', 'zufriert, und jetzt steht er still.')).toBeNull();
    expect(pair('Никто мне не сказал, что мы и', 'мы и он опоздаем на паром.')).toBeNull();
  });

  test('in a script without case gives no sign of a sentence closed early', () => {
    expect(pair('もう港が。', '凍っているとは。')).toBeNull();
  });

  test('is not judged where the source is no cut sentence, a label twice, or a line is empty', () => {
    expect(
      cutDefect(
        { source: 'Nobody told me that.', text: 'Niemand sagte es.' },
        { source: 'the harbour froze.', text: 'der Hafen fror zu...' },
      ),
    ).toBeNull();
    expect(
      cutDefect(
        { source: 'Nobody told me that.', text: 'Niemand sagte es.' },
        { source: 'the harbour froze.', text: 'der Hafen fror zu.' },
      ),
    ).toBeNull();
    expect(
      cutDefect({ source: '移動', text: 'Перемещение.' }, { source: '移動', text: 'перемещение' }),
    ).toBeNull();
    expect(pair('Mir hat das niemand gesagt.', '')).toBeNull();
  });
});

describe('two lines whose source ends a sentence on the first and starts one on the second', () => {
  const WHOLE = { first: 'Nobody told me that.', second: 'The harbour froze this early.' };
  const rows = (first: string, second: string, source = WHOLE) =>
    cutDefect({ source: source.first, text: first }, { source: source.second, text: second });

  test('are out of step when the translation of the second goes on in lower case', () => {
    expect(rows('Никто мне не сказал,', 'что гавань замёрзнет так рано.')).toBe('out_of_step');
    expect(rows('Das hat mir niemand gesagt.', '— und der Hafen ist schon zugefroren.')).toBe(
      'out_of_step',
    );
    expect(isOutOfStep(WHOLE.first, { source: WHOLE.second, text: 'что гавань замёрзнет.' })).toBe(
      true,
    );
  });

  test('are in step when the second starts a sentence too', () => {
    expect(rows('Никто мне не сказал.', 'Гавань замёрзла так рано.')).toBeNull();
  });

  test('say nothing where the first trails off or ends on a title, or the second opens with a tag that the sentence goes on after', () => {
    expect(
      rows('Никто мне не сказал...', 'что гавань замёрзнет.', {
        first: 'Nobody told me...',
        second: 'The harbour froze.',
      }),
    ).toBeNull();
    expect(
      rows('Этот зонт из дома', 'господина Мориваки.', {
        first: 'That umbrella belongs to Mr.',
        second: 'Moriwaki from the bakery.',
      }),
    ).toBeNull();
    expect(
      rows('Тише.', '<player>, гавань замёрзла.', {
        first: 'Quiet now.',
        second: 'So, <player>, the harbour froze.',
      }),
    ).toBeNull();
  });

  test.each([
    ['a tag', '<b>что</b> гавань замёрзнет.'],
    ['a tag in square brackets', '[b]что[/b] гавань замёрзнет.'],
    ['a tag with an attribute', '<color=#f00>dass</color> der Hafen zufriert.'],
    ['a tag closed in other letters', '<B>dass der Hafen</b> zufriert.'],
    ['two tags', '<b><i>что гавань</i></b> замёрзнет.'],
    ['two tags with a space between', ' [b] <i class="x">что</i>[/b] гавань замёрзнет.'],
  ])('are out of step when the second opens with %s that only formats it', (_name, text) => {
    expect(isOutOfStep(WHOLE.first, { source: WHOLE.second, text })).toBe(true);
  });

  test.each([
    ['the text it stands for', '<player>, гавань замёрзла.'],
    ['a placeholder', '⟦1⟧, der Hafen ist zugefroren.'],
    ['formatting, and then the text it stands for', '<b><player></b>, гавань замёрзла.'],
    ['an opening tag nothing closes', '<b>что гавань замёрзнет.'],
    ['a tag closed by one of another name', '<b>что</bold> гавань замёрзнет.'],
    ['a tag closed in other brackets', '<b>что[/b] гавань замёрзнет.'],
    ['a closing tag', '</b>что <b>гавань</b> замёрзнет.'],
    ['a bracket that ends no tag', '<что гавань замёрзнет.'],
  ])('say nothing when the second opens with %s', (_name, text) => {
    expect(isOutOfStep(WHOLE.first, { source: WHOLE.second, text })).toBe(false);
  });

  test('are judged in one pass over a very long run of tags', () => {
    const judged = (text: string) =>
      isOutOfStep(WHOLE.first, { source: WHOLE.second, text: `${text}что` });
    const TIMES = 50_000;
    expect(judged('<b>'.repeat(TIMES))).toBe(false);
    expect(judged('</b><b>'.repeat(TIMES))).toBe(false);
    expect(judged('<b></b>'.repeat(TIMES))).toBe(false);
    expect(judged('<'.repeat(TIMES))).toBe(false);
    expect(judged('</'.repeat(TIMES))).toBe(false);
    expect(judged(`${'<b>'.repeat(TIMES)}что${'</b>'.repeat(TIMES)}`)).toBe(true);
  });

  test('say nothing in a script without case, on either side', () => {
    expect(
      rows('Тише,', 'гавань замёрзла.', { first: '静かに。', second: '港が凍ったね。' }),
    ).toBeNull();
    expect(rows('静かに、', '港が凍ったね。')).toBeNull();
  });
});
