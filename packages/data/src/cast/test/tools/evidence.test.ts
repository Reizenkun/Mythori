import { describe, expect, test } from 'vitest';
import { namesOf } from '../../../name-matching/index.ts';
import { castReading, numbered, verifiedCast } from '../../tools/evidence.ts';
import type { CastCard, CastEvidence, CastLine, CastReading } from '../../types/cast.ts';

function aCard(source: string, aliases: string[] = []): CastCard {
  return { id: `card of ${source}`, source, aliases };
}

function aLine(source: string, fields: Partial<CastLine> = {}): CastLine {
  const kind = typeof fields.speaker === 'string' ? 'dialogue' : 'narration';
  return { id: `id of ${source}`, kind, speaker: null, source, ...fields };
}

const saidBy = (speaker: string, source: string) => aLine(source, { speaker });

/** `count` lines, each made from its number. */
const linesOf = (count: number, line: (i: number) => CastLine) =>
  Array.from({ length: count }, (_, i) => line(i));

/** The readings of the cards that something speaks of, each beside the names of all the others. */
function readingsOf(cards: CastCard[], lines: CastLine[]): CastReading[] {
  return cards.flatMap((card) => {
    const others = cards.filter((other) => other !== card).flatMap((other) => namesOf(other));
    return castReading(card, lines, others) ?? [];
  });
}

/** The first portion of each card, as one question. */
function firstQuestion(cards: CastCard[], lines: CastLine[]): CastEvidence[] {
  const asked = readingsOf(cards, lines).map(({ id, names, portions }) => ({
    id,
    names,
    lines: portions[0] ?? [],
  }));
  return numbered(asked);
}

const textsOf = (character: CastEvidence | undefined) => character?.lines.map(({ text }) => text);

describe('what the game says of a character', () => {
  test.each([
    {
      script: 'Latin',
      woman: 'Velna',
      ofHer: 'A girl who sells maps.<br>Lives over the shop.',
      man: 'Orrick',
      ofHim: 'A smith by trade, he talks little.',
    },
    {
      script: 'Cyrillic',
      woman: 'Златка',
      ofHer: 'Девочка, что продаёт карты.<BR/>Живёт над лавкой.',
      man: 'Орвин',
      ofHim: 'Кузнец, говорит мало.',
    },
    {
      script: 'Japanese',
      woman: '小夏',
      ofHer: '地図を売る少女。<br />店の二階に住む。',
      man: '岩吉',
      ofHim: '無口な鍛冶屋の男。',
    },
  ])("a table's description in $script letters goes with its name, and to nobody else", (row) => {
    const table = [
      aLine(row.woman, { kind: 'name' }),
      aLine(row.ofHer, { kind: 'system' }),
      aLine(row.man, { kind: 'name' }),
      aLine(row.ofHim, { kind: 'system' }),
    ];
    const [her, him] = firstQuestion([aCard(row.woman), aCard(row.man)], table);
    expect(textsOf(her)).toEqual([row.ofHer.replace(/<.*>/, ' ')]);
    expect(textsOf(him)).toEqual([row.ofHim]);
  });

  test('a description the character speaks itself is shown once', () => {
    const lines = [
      aLine('Velna', { kind: 'name' }),
      saidBy('Velna', 'They say I ask too much.'),
      saidBy('Orrick', 'Velna is late again.'),
    ];
    const [velna] = firstQuestion([aCard('Velna')], lines);
    expect(textsOf(velna)).toEqual(['They say I ask too much.', 'Velna is late again.']);
  });

  test('others speak of a character, and they speak for themselves; numbers run through the whole question', () => {
    const lines = [
      saidBy('岩吉', '小夏を見たか。'),
      saidBy('岩吉', '祭りの間は寝ていた。'),
      saidBy('小夏', 'この店は私のものだ。'),
    ];
    expect(firstQuestion([aCard('小夏'), aCard('岩吉')], lines)).toEqual([
      {
        id: '小夏',
        names: ['小夏'],
        lines: [
          { n: 1, id: 'id of 小夏を見たか。', text: '小夏を見たか。' },
          { n: 2, id: 'id of この店は私のものだ。', text: 'この店は私のものだ。' },
        ],
      },
      {
        id: '岩吉',
        names: ['岩吉'],
        lines: [
          { n: 3, id: 'id of 小夏を見たか。', text: '小夏を見たか。' },
          { n: 4, id: 'id of 祭りの間は寝ていた。', text: '祭りの間は寝ていた。' },
        ],
      },
    ]);
  });

  test('a character is found by another name too, and the reading keeps both', () => {
    const [velna] = readingsOf([aCard('Velna', ['Mapmaker'])], [aLine('The Mapmaker left.')]);
    expect(velna).toEqual({
      id: 'Velna',
      names: ['Velna', 'Mapmaker'],
      portions: [[{ id: 'id of The Mapmaker left.', text: 'The Mapmaker left.' }]],
    });
  });

  test('the first mentions all come, then a spread through the rest', () => {
    const lines = linesOf(100, (i) => saidBy('Orrick', `Velna said ${i}.`));
    const texts = textsOf(firstQuestion([aCard('Velna')], lines)[0]) ?? [];
    expect(texts).toHaveLength(8 + 16);
    expect(texts.slice(0, 8)).toEqual(Array.from({ length: 8 }, (_, i) => `Velna said ${i}.`));
    expect(texts.at(-1)).toContain('Velna said 9');
  });

  test('the first portion is three descriptions, eight first mentions, sixteen more and five own lines', () => {
    const lines = [
      ...linesOf(30, (i) => saidBy('Златка', `Я говорю ${i}.`)),
      ...linesOf(60, (i) => saidBy('Орвин', `Златка сказала ${i}.`)),
      ...[0, 1, 2, 3].flatMap((i) => [
        aLine('Златка', { kind: 'name' }),
        aLine(`Описание ${i}.`, { kind: 'system' }),
      ]),
    ];
    const texts = textsOf(firstQuestion([aCard('Златка')], lines)[0]) ?? [];
    const groups = texts.map((text) => text.split(' ')[0]);
    expect(groups).toEqual([
      ...Array.from({ length: 3 }, () => 'Описание'),
      ...Array.from({ length: 8 + 16 }, () => 'Златка'),
      ...Array.from({ length: 5 }, () => 'Я'),
    ]);
  });

  test('of a long line its first 300 characters are shown', () => {
    const [velna] = firstQuestion([aCard('Velna')], [aLine(`Velna ${'x'.repeat(400)}`)]);
    expect(textsOf(velna)).toEqual([`Velna ${'x'.repeat(294)}`]);
  });

  test('a card nothing speaks of has no reading', () => {
    const lines = [saidBy('Orrick', 'Velna is late again.'), aLine('Mirelle', { kind: 'name' })];
    expect(castReading(aCard('Mirelle'), lines, ['Velna', 'Orrick'])).toBeNull();
  });

  test("a line that names another character whose longer name holds the card's is not about the card", () => {
    const lines = [aLine('小夏子が笑った。'), aLine('小夏が来た。')];
    const [her] = firstQuestion([aCard('小夏'), aCard('小夏子')], lines);
    expect(textsOf(her)).toEqual(['小夏が来た。']);
  });
});

describe('every line that concerns a character', () => {
  const lines = [
    ...linesOf(100, (i) => saidBy('Orrick', `Velna said ${i}.`)),
    ...linesOf(70, (i) => saidBy('Velna', `I say ${i}.`)),
  ];
  const portions = (castReading(aCard('Velna'), lines, ['Orrick'])?.portions ?? []).map((portion) =>
    portion.map(({ text }) => text),
  );

  test('the first portion is the sample; the later ones hold every other line once', () => {
    expect(portions[0]).toHaveLength(8 + 16 + 5);
    const all = portions.flat();
    expect(all).toHaveLength(170);
    expect(new Set(all).size).toBe(170);
  });

  test('a later portion is spread through the whole story', () => {
    const numbers = portions[1]?.map((text) => Number(text.match(/\d+/)?.[0])) ?? [];
    expect(Math.min(...numbers)).toBeLessThan(20);
    expect(Math.max(...numbers)).toBeGreaterThan(80);
  });

  test.each([
    { left: 32, sizes: [32] },
    { left: 64, sizes: [32, 32] },
    { left: 65, sizes: [22, 22, 21] },
  ])('$left lines after the first portion make portions of at most 32', ({ left, sizes }) => {
    const mentions = linesOf(8 + 16 + left, (i) => saidBy('Orrick', `Velna said ${i}.`));
    const reading = castReading(aCard('Velna'), mentions, ['Orrick']);
    expect(reading?.portions.slice(1).map((portion) => portion.length)).toEqual(sizes);
  });

  test('what others say comes before what the character says', () => {
    const isOwn = portions.slice(1).map((portion) => portion[0]?.startsWith('I say'));
    expect(isOwn).toEqual([false, false, false, true, true, true]);
  });
});

describe('what holds of an answer', () => {
  const ofHer = saidBy('Orrick', 'A young woman, Velna.');
  const asked = firstQuestion(
    [aCard('Velna'), aCard('Tamsin')],
    [ofHer, saidBy('Orrick', 'Tamsin is her friend.')],
  );

  test('a gender holds with a line given for that very character', () => {
    const answer = { characters: [{ id: 'Velna', gender: 'f' as const, line: 1 }] };
    expect(verifiedCast(answer, asked)).toEqual([{ id: 'Velna', gender: 'f', lineId: ofHer.id }]);
  });

  test('a made-up line, a line of someone else, an unknown and a stranger do not', () => {
    const answer = {
      characters: [
        { id: 'Velna', gender: 'f' as const, line: 99 },
        { id: 'Tamsin', gender: 'f' as const, line: 1 },
        { id: 'Velna', gender: 'unknown' as const, line: 1 },
        { id: 'Mirelle', gender: 'f' as const, line: 1 },
      ],
    };
    expect(verifiedCast(answer, asked)).toEqual([]);
  });
});
