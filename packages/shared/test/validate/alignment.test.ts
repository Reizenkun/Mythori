import { describe, expect, test } from 'vitest';
import { slippedRows } from '../../src/validate/alignment.ts';
import { validateChunk } from '../../src/validate/chunk.ts';

/** The value at a place; one that is not there is a mistake of the test. */
function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`no value at ${index} of ${values.length}`);
  return value;
}

const rows = (pairs: [string, string][]) => pairs.map(([source, text]) => ({ source, text }));

// A game that cuts sentences across rows, and what a model made of them: the
// whole of «climb up tomorrow» on its first row, so «up tomorrow.» took the
// next sentence, and so on, twice over, with every number answered.
const SOURCE = [
  'Perhaps we could paint the shutters yellow... Will',
  'Miyabi lend us the longer of her old ladders before',
  'next Sunday?',
  'The tower clock has stopped, so we all must climb',
  'up tomorrow.',
  'My spare gears sleep in this tin.',
  '...Is that one bent again?',
  'The wind is rising again... Somebody must see that',
  "the kites aren't left outside.",
  'We promised the baker six new signs before Friday.',
  'All right... The red ink dries over there, so...',
  'Well... Which song will they open the parade with? Maybe',
  'I could teach them all that slow waltz, but...will',
  'Kazuma agree...?',
  '*cough* This tea is cold, so my scarf stays on...',
  "Oh? You haven't lost the key, have you...?",
];
const STRAIGHT = [
  'Может, и покрасим ставни в жёлтый цвет... Интересно,',
  'Мияби одолжит нам к воскресенью свою',
  'длинную садовую лестницу?',
  'Часы на башне встали, поэтому нам всем завтра нужно',
  'лезть наверх.',
  'Шестерни у меня в той коробке.',
  '...Эта снова погнута?',
  'Ветер опять усиливается... Кому-то нужно проследить, чтобы',
  'змеев спрятали.',
  'Мы пообещали пекарю шесть новых вывесок уже к пятнице.',
  'Ладно... Красная краска сохнет там, но...',
  'Ох... Какой песней они откроют парад? Может быть',
  'стоило бы научить их всех медленному вальсу, но... а согласен ли',
  'Кадзума со мной?..',
  '*кашляет* Чай давно остыл, поэтому шарф я не снимаю...',
  'Ой? Вы же не потеряли ключ, да?..',
];
const SLIPPED = [
  at(STRAIGHT, 0),
  at(STRAIGHT, 1),
  at(STRAIGHT, 2),
  'Часы на башне встали, поэтому нам всем завтра нужно лезть наверх.',
  at(STRAIGHT, 5),
  at(STRAIGHT, 6),
  'Ветер опять усиливается... Кому-то нужно проследить, чтобы змеев спрятали.',
  at(STRAIGHT, 9),
  at(STRAIGHT, 10),
  'Надо нам закончить всё до пятницы.',
  'Ладно... Красная краска сохнет там, но...',
  at(STRAIGHT, 13),
  at(STRAIGHT, 14),
  at(STRAIGHT, 15),
  'Ну и пусть. На завтра всё равно обещали ливень...',
  'Апч... Эхх, Аки...',
];
const zip = (texts: string[]) => rows(SOURCE.map((source, i) => [source, at(texts, i)]));

describe('a slip', () => {
  test('is found from the row whose sentence took the next one, in a chunk with every number answered', () => {
    const [range, ...others] = slippedRows(zip(SLIPPED));
    expect(others).toEqual([]);
    expect(range?.from).toBeLessThanOrEqual(4);
    expect(range?.to).toBeGreaterThanOrEqual(14);
  });

  test('is not claimed of the same rows when each holds its own text', () => {
    expect(slippedRows(zip(STRAIGHT))).toEqual([]);
  });

  test('is found in a script without capitals, at another ratio of letters', () => {
    const chinese = [
      '窗板也许该刷成黄色……不知',
      '雅能不能在周日前借',
      '给我们一架长梯？',
      '塔上的钟停了，我们明天都得',
      '爬上去修。',
      '备用齿轮放在铁盒里。',
      '……这个又弯了吗？',
      '风又变得很大了……得有人确保',
      '风筝都收进来。',
      '周五前要做好六块招牌。',
      '好吧……红色的油漆在那边晾着，所以……',
      '哎……游行用哪首歌呢？说不定',
      '该教大家跳慢的华尔兹，可是……',
      '和马会同意吗……？',
      '*咳嗽* 茶都凉了，围巾先不摘了……',
      '哦？你没丢钥匙吧……？',
    ];
    expect(slippedRows(zip(chinese))).toEqual([]);
    const slipped = [
      ...chinese.slice(0, 3),
      '塔上的钟停了，我们明天都得爬上去修。',
      ...chinese.slice(5, 16),
      '算了，反正明天会下雨……',
    ];
    expect(slippedRows(zip(slipped)).length).toBeGreaterThan(0);
  });

  test('is found in a game written in Japanese', () => {
    const source = [
      '庭で鳥がよく歌うので、',
      '一緒に聞いてみませんか。',
      'ええ、ぜひとも！',
      'でも、まずは植木鉢を',
      '運び出さないと。',
      '半分は僕が持つよ。',
      'えっ？たすかるよ！',
      'どこへ並べようか。',
      'ひとまず窓際に',
      '置こうかな。',
      'じゃあ、押さえて。',
      'なかなか重いね……',
    ];
    const straight = [
      'Дрозды так звонки, что',
      'не послушать ли нам их с балкона?',
      'Да, с радостью!',
      'Но сперва надо бы',
      'вынести те цветочные горшки.',
      'Я возьму пару.',
      'Ого? Вот выручил!',
      'Куда ставить?',
      'Наверное, сперва',
      'расставим их под окном.',
      'Хорошо, придержи мне дверь.',
      'Тяжеленный груз...',
    ];
    expect(slippedRows(rows(source.map((s, i) => [s, at(straight, i)])))).toEqual([]);
    const slipped = [
      at(straight, 0),
      at(straight, 1),
      at(straight, 2),
      'Но сперва надо бы вынести те цветочные горшки.',
      ...straight.slice(5),
      'Ладно, за дело.',
    ];
    expect(slippedRows(rows(source.map((s, i) => [s, at(slipped, i)]))).length).toBeGreaterThan(0);
  });
});

describe('no slip', () => {
  // A table of items: each block fits as well a block further on, by next to nothing on each row.
  test('in a table of repeating blocks', () => {
    const blocks = ['Rug (Bk)', 'Rug (Br)', 'Rug (R)', 'Rug (O)', 'Rug (Y)', 'Rug (G)'].flatMap(
      (name, i) => [
        [name, `Дорожка (${['чёрн.', 'кор.', 'кр.', 'ор.', 'жёлт.', 'зел.'][i]})`] as [
          string,
          string,
        ],
        ['A rug with a handsome woven border.', 'Дорожка с красивой каймой.'] as [string, string],
        [
          'Keeps the floors warm on a winter evening.',
          'Согревает пол даже самым зимним вечером.',
        ] as [string, string],
        [
          'The pattern can be changed by any weaver.',
          'Узор можно поменять у любого ткача в столице.',
        ] as [string, string],
      ],
    );
    expect(slippedRows(rows(blocks))).toEqual([]);
  });

  test('in rows of whole sentences of any length', () => {
    expect(
      slippedRows(
        rows([
          ['「いいとも」', '«Да, конечно»'],
          ['猫が木陰で眠った。', 'Кот спал в тени.'],
          ['「今夜も焼くの？」', '«Снова печёшь хлеб?»'],
          ['港の灯りが一つずつ消えていく。', 'Огни в порту все гасли.'],
          ['「うむ」', '«Угу»'],
          ['坂の上で、風見だけが回っていた。', 'На склоне вертелся флюгер.'],
          ['店主は釜の火を落とした。', 'Хозяйка погасила огонь в печи.'],
        ]),
      ),
    ).toEqual([]);
  });

  test('is claimed of a chunk too short to say', () => {
    expect(slippedRows(zip(SLIPPED).slice(3, 7))).toEqual([]);
  });
});

describe('the check of a chunk', () => {
  const lines = SOURCE.map((source, i) => ({ n: i + 41, source, kind: 'dialogue' }));
  const items = (texts: string[]) => texts.map((text, i) => ({ n: i + 41, text }));

  test('sends each slipped row back, and says on the first how far it goes', () => {
    const issues = validateChunk(lines, items(SLIPPED), { target: 'ru', source: 'en' }).filter(
      (i) => i.code === 'chunk.shifted',
    );
    const numbers = issues.flatMap((i) => i.n ?? []);
    const [from, to] = [at(numbers, 0), at(numbers, numbers.length - 1)];
    expect(from).toBeLessThanOrEqual(45);
    expect(to).toBeGreaterThanOrEqual(54);
    expect(issues.map((i) => i.n)).toEqual(
      Array.from({ length: to - from + 1 }, (_, i) => from + i),
    );
    expect(issues[0]?.detail).toBe(`lines ${from} to ${to} hold each other's text`);
    expect(issues.slice(1).every((i) => !i.detail)).toBe(true);
  });

  test('is silent on a chunk that reads straight', () => {
    expect(
      validateChunk(lines, items(STRAIGHT), { target: 'ru', source: 'en' }).filter(
        (i) => i.code === 'chunk.shifted',
      ),
    ).toEqual([]);
  });

  test('asks for a number gone before it reads the rows', () => {
    const issues = validateChunk(lines, items(SLIPPED).slice(1), { target: 'ru', source: 'en' });
    expect(issues.some((i) => i.code === 'chunk.missing_line')).toBe(true);
    expect(issues.some((i) => i.code === 'chunk.shifted')).toBe(false);
  });
});
