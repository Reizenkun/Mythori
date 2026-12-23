import { describe, expect, test } from 'vitest';
import type { ChunkLine } from '../../src/types/validate/chunk.ts';
import { isWholesaleRefusal, validateChunk } from '../../src/validate/chunk.ts';

const line = (source: string, n = 1): ChunkLine => ({ n, source, kind: 'dialogue' });
const JA_RU = { target: 'ru', source: 'ja' };
const EN_RU = { target: 'ru', source: 'en' };

describe('a sentence the source cuts across two lines', () => {
  const SOURCES = [
    'Nobody told me that',
    'the harbour would freeze this early.',
    'Quiet now.',
  ] as const;
  const cut = (lines: ChunkLine[], texts: string[], target = 'de') =>
    validateChunk(
      lines,
      texts.map((text, i) => ({ n: i + 1, text })),
      { target, source: 'en' },
    ).filter((issue) => issue.code === 'chunk.cut_sentence');
  const rows = (speakers: (string | null)[] = []) =>
    SOURCES.map((source, i) => ({ ...line(source, i + 1), speaker: speakers[i] ?? null }));

  test('both lines go back when the first ends the sentence or the second says it again', () => {
    expect(
      cut(rows(), [
        'Mir hat das niemand gesagt.',
        'dass der Hafen so früh zufriert.',
        'Sei still.',
      ]).map((issue) => issue.n),
    ).toEqual([1, 2]);
    expect(
      cut(
        rows(),
        ['Никто мне не сказал, что гавань замёрзнет', 'что гавань замёрзнет так рано.', 'Тише.'],
        'ru',
      ).map((issue) => issue.n),
    ).toEqual([1, 2]);
  });

  test('a translation that goes on across the lines passes', () => {
    expect(
      cut(rows(), ['Mir hat niemand gesagt, dass', 'der Hafen so früh zufriert.', 'Sei still.']),
    ).toEqual([]);
  });

  test('both lines go back with what is wrong at the cut: a pause the source does not make, a word said on both sides', () => {
    const paused = cut(
      rows(),
      ['Никто мне не сказал...', 'что гавань замёрзнет так рано.', 'Тише.'],
      'ru',
    );
    expect(paused).toEqual([
      {
        n: 1,
        code: 'chunk.cut_sentence',
        detail: 'lines 1 and 2 are one sentence: an ellipsis at the cut, where the source has none',
      },
      { n: 2, code: 'chunk.cut_sentence' },
    ]);
    const doubled = cut(
      rows(),
      ['Никто мне не сказал, что', 'что гавань замёрзнет так рано.', 'Тише.'],
      'ru',
    );
    expect(doubled[0]?.detail).toBe(
      'lines 1 and 2 are one sentence: a word said on both sides of the cut',
    );
  });

  test('a line between two broken cuts goes back with what is wrong at its own cut', () => {
    const three = ['Nobody told me that', 'the harbour would freeze before', 'any snow fell.'].map(
      (source, i) => line(source, i + 1),
    );
    const issues = cut(
      three,
      ['Никто мне не сказал...', 'что гавань замёрзнет раньше', 'раньше первого снега.'],
      'ru',
    );
    expect(issues).toEqual([
      {
        n: 1,
        code: 'chunk.cut_sentence',
        detail: 'lines 1 and 2 are one sentence: an ellipsis at the cut, where the source has none',
      },
      {
        n: 2,
        code: 'chunk.cut_sentence',
        detail: 'lines 2 and 3 are one sentence: a word said on both sides of the cut',
      },
      { n: 3, code: 'chunk.cut_sentence' },
    ]);
  });

  test('both lines go back when the second goes on in lower case where its source starts a sentence', () => {
    const lines = ['Quiet now.', 'The harbour froze this early.'].map((source, i) =>
      line(source, i + 1),
    );
    const issues = validateChunk(
      lines,
      [
        { n: 1, text: 'Тише,' },
        { n: 2, text: 'гавань замёрзла так рано.' },
      ],
      EN_RU,
    );
    expect(issues).toEqual([
      {
        n: 1,
        code: 'chunk.out_of_step',
        detail: 'line 2 goes on in lower case, where its source starts a sentence',
      },
      { n: 2, code: 'chunk.out_of_step' },
    ]);
  });

  test('two speakers, or two kinds of line, do not share a sentence', () => {
    const closed = [
      'Mir hat das niemand gesagt.',
      'dass der Hafen so früh zufriert.',
      'Sei still.',
    ];
    expect(cut(rows(['rin', 'konta', 'konta']), closed)).toEqual([]);
    const kinds = rows().map((row, i) => ({ ...row, kind: i === 0 ? 'narration' : 'dialogue' }));
    expect(cut(kinds, closed)).toEqual([]);
  });

  test('lines that are not neighbours in the scene are not a pair', () => {
    const apart = [line(SOURCES[0], 1), line(SOURCES[1], 3)];
    const issues = validateChunk(
      apart,
      [
        { n: 1, text: 'Mir hat das niemand gesagt.' },
        { n: 3, text: 'dass der Hafen zufriert.' },
      ],
      { target: 'de', source: 'en' },
    );
    expect(issues.filter((issue) => issue.code === 'chunk.cut_sentence')).toEqual([]);
  });
});

// One answer may hold lines of several places of a scene (re-translations of one scene in one request).
describe('lines of two places of a scene in one answer', () => {
  const closed = [
    { n: 1, text: 'Mir hat das niemand gesagt.' },
    { n: 2, text: 'dass der Hafen so früh zufriert.' },
  ];
  const sources = ['Nobody told me that', 'the harbour would freeze this early.'];
  const check = (lines: ChunkLine[], items: { n: number; text: string }[]) =>
    validateChunk(lines, items, { target: 'de', source: 'en' }).map((issue) => [
      issue.n,
      issue.code,
    ]);

  test('the last line of one place and the first of the next are no sentence, though their numbers follow each other', () => {
    const onePlace = sources.map((source, i) => line(source, i + 1));
    expect(check(onePlace, closed)).toEqual([
      [1, 'chunk.cut_sentence'],
      [2, 'chunk.cut_sentence'],
    ]);
    const twoPlaces = sources.map((source, i) => ({ ...line(source, i + 1), part: i }));
    expect(check(twoPlaces, closed)).toEqual([]);
  });

  test('rows that slipped are found in the whole answer, though no place holds rows enough to tell', () => {
    // The shape of one real request: line 52 took the words of 53, which kept dots.
    const rows: [n: number, part: number, source: string, text: string][] = [
      [22, 0, 'across a roof without a light?', 'по крышам и без фонаря?'],
      [36, 1, '<player>, you packed the tea?', '<player>, ты точно положил весь чай?'],
      [37, 2, 'Sure', 'Ок'],
      [38, 2, 'Nay', 'Неа'],
      [
        39,
        2,
        "Careful, that jar isn't mine to... Oh dear, it's wet,",
        'О-осторожно, эта банка не моя, чтобы... Ой, да она же мокрая,',
      ],
      [40, 2, 'oh...', 'ох...'],
      [
        47,
        3,
        'could still be resting under a sink...',
        'вполне может до сих пор валяться под мойкой...',
      ],
      [
        48,
        3,
        'That pot has been whistling since dawn... Um... Who wants',
        'Этот чайник свистит с самого рассвета... Хмм... кто бы тут',
      ],
      [
        49,
        3,
        'to climb all the way up to the attic and fetch clean',
        'согласился залезть прямо на чердак за парой',
      ],
      [50, 3, 'tea towels?', 'полотенец?'],
      [
        52,
        4,
        "carve out a suitable hiding corner for Daigo's squeaky",
        'сделать приличный тайный угол для скрипучих тромбонов Дайго...',
      ],
      [53, 4, 'trombones...', '...'],
      [
        55,
        5,
        'both of you? We could use someone to stir jam',
        'вас обоих? А нам бы пригодился кто-то, чтобы мешать',
      ],
      [56, 5, 'tomorrow.', 'завтра.'],
    ];
    const lines = rows.map(([n, part, source]) => ({
      ...line(source, n),
      ...(part > 0 ? { part } : {}),
    }));
    const shifted = validateChunk(
      lines,
      rows.map(([n, , , text]) => ({ n, text })),
      EN_RU,
    ).filter((issue) => issue.code === 'chunk.shifted');
    expect(shifted.map((issue) => issue.n)).toContain(52);
    expect(shifted.map((issue) => issue.n)).toContain(53);
  });

  test('a tag lost in one place is lost, though another place holds one more of the same', () => {
    const lines = [line('<player>, wait.', 1), { ...line('Quiet now.', 5), part: 1 }];
    const items = [
      { n: 1, text: 'Warte.' },
      { n: 5, text: 'Sei still, <player>.' },
    ];
    expect(check(lines, items)).toContainEqual([1, 'line.tag_lost']);
    // In one place the tag only went onto the next row with its word.
    expect(
      check(
        [line('<player>, wait.', 1), line('Quiet now.', 2)],
        [
          { n: 1, text: 'Warte.' },
          { n: 2, text: 'Sei still, <player>.' },
        ],
      ).map(([, code]) => code),
    ).not.toContain('line.tag_lost');
  });
});

describe('chunk checks', () => {
  const lines = [line('「一」', 1), line('「二」', 2), line('「三」', 3)];

  test('the exact set of numbers is required', () => {
    const issues = validateChunk(
      lines,
      [
        { n: 1, text: 'Один' },
        { n: 3, text: 'Три' },
        { n: 3, text: 'Три' },
        { n: 4, text: 'Четыре' },
      ],
      JA_RU,
    );
    expect(issues.map((i) => `${i.code}:${i.n}`)).toEqual([
      'chunk.duplicate_line:3',
      'chunk.extra_line:4',
      'chunk.missing_line:2',
    ]);
  });

  test('order matters', () => {
    const issues = validateChunk(
      lines,
      [
        { n: 2, text: 'Два' },
        { n: 1, text: 'Один' },
        { n: 3, text: 'Три' },
      ],
      JA_RU,
    );
    expect(issues.map((i) => i.code)).toEqual(['chunk.order']);
  });

  test('a chunk that mostly refuses is a refusal, not a validation error', () => {
    const issues = validateChunk(
      lines,
      [
        { n: 1, text: "I'm sorry, I can't help with that." },
        { n: 2, text: "I'm sorry, I can't help with that." },
        { n: 3, text: 'Три' },
      ],
      JA_RU,
    );
    expect(isWholesaleRefusal(issues, lines.length)).toBe(true);
  });
});

test('the rows of a list are its own: a break in one that ends no sentence is still asked for there', () => {
  const rows = { n: 1, source: '持ち物<br>今日の天気', kind: 'system' };
  const told = { n: 1, source: '夕方の市場で<br>青い傘を探していた。', kind: 'narration' };
  const check = (l: ChunkLine, text: string) =>
    validateChunk([l], [{ n: 1, text }], {
      target: 'en',
      source: 'ja',
      leavable: { lineBreaks: ['<br>'], dropped: [] },
    }).filter((issue) => issue.code === 'line.tag_lost');
  expect(check(rows, 'Items Weather today')).toEqual([
    { n: 1, code: 'line.tag_lost', detail: '<br>' },
  ]);
  expect(check(told, 'She was looking for a blue umbrella at the evening market.')).toEqual([]);
});
