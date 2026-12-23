import { describe, expect, test } from 'vitest';
import type { ChunkLine, ValidateOptions } from '../../src/types/validate/chunk.ts';
import { isWholesaleRefusal, validateChunk } from '../../src/validate/chunk.ts';
import { isIdentifier } from '../../src/validate/identifier.ts';
import { isPunctuationOnly, validateLine, withoutKindEcho } from '../../src/validate/line.ts';
import { lostTags } from '../../src/validate/tags.ts';

const line = (source: string, n = 1): ChunkLine => ({ n, source, kind: 'dialogue' });
// Most lines here are Japanese, translated into Russian; each check is given both languages.
const JA_RU = { target: 'ru', source: 'ja' };
const EN_RU = { target: 'ru', source: 'en' };
const codes = (source: string, text: string, opts: Partial<ValidateOptions> = {}) =>
  validateLine(line(source), text, { ...JA_RU, ...opts }).map((i) => i.code);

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

describe("the game's tags", () => {
  const rows = (...sources: string[]) => sources.map((source, i) => line(source, i + 1));
  const tagged = (lines: ChunkLine[], ...texts: string[]) =>
    validateChunk(
      lines,
      texts.map((text, i) => ({ n: i + 1, text })),
      { target: 'ru', source: 'en' },
    ).filter((issue) => issue.code === 'line.tag_lost');

  test('what is missing is named, as many times as it is missing, with what the tag carries', () => {
    expect(lostTags('<strong>Hi</strong>', 'Привет')).toEqual(['<strong>', '</strong>']);
    expect(lostTags('<player> and <player>', '<player> и он')).toEqual(['<player>']);
    expect(lostTags('<speed 2.0>Go', '<speed 3.0>Иди')).toEqual(['<speed 2.0>']);
    expect(lostTags('<value=3> left<br/>', 'осталось <value=3><br/>')).toEqual([]);
  });

  test('a tag that carries words of the original is kept by its name, the words being translated', () => {
    expect(lostTags('<ruby=かんじ>漢字</ruby>', '<ruby=кандзи>иероглифы</ruby>')).toEqual([]);
    // Left out whole, the reading is no loss: the words it stood over are in the translation as plain text.
    expect(lostTags('<ruby=かんじ>漢字</ruby>', 'иероглифы')).toEqual([]);
    expect(lostTags('<color=red>Hi</color>', '<color=rot>Привет</color>')).toEqual(['<color=red>']);
    // Kept as it was, the reading is the original's text left in; translated, the line passes.
    const ruby = line('<ruby=かんじ>漢字</ruby>を読む');
    expect(
      validateChunk([ruby], [{ n: 1, text: '<ruby=кандзи>иероглифы</ruby> читать' }], JA_RU),
    ).toEqual([]);
  });

  test('a tag that holds a tag is kept whole: the inner one alone does not keep it', () => {
    expect(lostTags('<icon <value 1> 20 -15> Buttons', '<value 1> Пуговицы')).toEqual([
      '<icon <value 1> 20 -15>',
    ]);
    expect(lostTags('<icon <value 1> 20 -15> Buttons', '<icon <value 1> 20 -15> Пуговицы')).toEqual(
      [],
    );
  });

  test('angle brackets that are no tag are nothing to keep', () => {
    expect(lostTags('I <3 you, 2 < 3 > 1', 'Я люблю тебя, 2 меньше 3')).toEqual([]);
  });

  test("a language tag is not this check's to say: a translation changes the language", () => {
    expect(lostTags('<lang JP>回転</lang>', 'Вращение')).toEqual([]);
    expect(tagged(rows('<lang JP>回転</lang>'), 'Вращение')).toEqual([]);
  });

  test('a tag lost is caught on the row that held it, one whose other end is on another row too', () => {
    const lines = rows('<speed 2.0><strong>Open the gate', 'OOOOO</strong></speed>', 'Phew...');
    expect(tagged(lines, 'Открой', 'ООООО', 'Уфф...')).toEqual([
      { n: 1, code: 'line.tag_lost', detail: '<speed 2.0> <strong>' },
      { n: 2, code: 'line.tag_lost', detail: '</strong> </speed>' },
    ]);
    expect(tagged(lines, '<speed 2.0><strong>Открой', 'ООООО</strong></speed>', 'Уфф...')).toEqual(
      [],
    );
  });

  // "Is the parcel yours, <player>? Who else would order" came back with the name a row away, in order the language needs.
  test('a tag that went with its word onto the next row is not lost', () => {
    const lines = rows('Is the parcel yours, <player>? Who else would order', 'so many candles?');
    expect(tagged(lines, 'Кто ещё мог заказать столько', 'свечей сразу, <player>?')).toEqual([]);
  });

  test('a tag gone from the whole chunk is said once, on its own row, though another row holds the same tag', () => {
    const lines = rows('<player>, wait.', 'Hey, <player>.');
    expect(tagged(lines, 'Подожди.', 'Эй, <player>.')).toEqual([
      { n: 1, code: 'line.tag_lost', detail: '<player>' },
    ]);
  });

  test('a row that lost a tag twice, once only onto the next row, is told of the one the chunk lost', () => {
    const lines = rows('<b>Hey</b>, <b>you</b>.', 'Wait.');
    expect(tagged(lines, 'Эй, ты.', 'Подожди, <b>ты</b>.')).toEqual([
      { n: 1, code: 'line.tag_lost', detail: '<b> </b>' },
    ]);
  });
});

describe('line checks', () => {
  test.each([
    ['「今日は晴れだね」', 'Сегодня ясно, да?', []],
    ['「今日は晴れだね」', '', ['line.empty']],
    ['「今日は晴れだね」', 'Сегодня 晴れ, да?', ['line.source_left']],
    ['「今日は晴れだね」', 'Сегодня ясно, да? مرحبا', ['line.foreign_script']],
    ['「今日は晴れだね」', 'Сегодня яcно, да?', ['line.mixed_script_word']],
    ['「何かあった？」', 'Случилось jakim-то образом?', ['line.mixed_script_word']],
    ['「そうだね」', 'Да (см. выше)', ['line.model_note']],
    ['「お願い、ここを開けて」', 'Извините, я не могу перевести это.', ['line.soft_refusal']],
    ['「走って！　お願い、走って！」', 'Беги! Прошу, беги скор', ['line.cut_off']],
    ['「あ」', 'А'.repeat(40), ['line.repetition']],
  ])('%s -> %s', (source, text, expected) => {
    expect(codes(source, text)).toEqual(expected as string[]);
  });

  test('placeholders must survive', () => {
    expect(validateLine(line('⟦1⟧を見た'), 'Видел это', JA_RU).map((i) => i.code)).toEqual([
      'line.placeholder_lost',
    ]);
    expect(validateLine(line('⟦1⟧を見た'), 'Видел ⟦1⟧', JA_RU)).toEqual([]);
    expect(validateLine(line('⟦1⟧と⟦2⟧を見た'), 'Видел ⟦2⟧', JA_RU)).toEqual([
      { n: 1, code: 'line.placeholder_lost', detail: '⟦1⟧' },
    ]);
    expect(validateLine(line('⟦1⟧と⟦2⟧を見た'), 'Видел ⟦1⟧ и ⟦2⟧', JA_RU)).toEqual([]);
  });

  // A scream the game draws out: every attempt gave it back, and no translation could pass.
  test('a repetition the source has itself is no model running away', () => {
    const en = EN_RU;
    expect(
      codes(
        'OO   OO   OOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOO</strong></speed>',
        'ОО ОО ООООООООООООООООООООООООООООООООООО',
        en,
      ),
    ).not.toContain('line.repetition');
    expect(codes('Good evening to you, old sailor.', 'Добрый вечер, '.repeat(12), en)).toContain(
      'line.repetition',
    );
  });

  // One game's rows cut "Ms." from "Marina": every line that reached the user as cut off was right.
  test('a title whose name went onto the next row ends no sentence; a short word that does stays caught', () => {
    const en = EN_RU;
    expect(
      codes(
        'The split shade of the paper lamp I borrowed from Ms.',
        'Рваный абажур бумажной лампы, что я одолжил у госпожи',
        en,
      ),
    ).toEqual([]);
    expect(
      codes('This is the bench where I first met Mr.', 'На той скамье я встретил господина', en),
    ).toEqual([]);
    expect(
      codes('Only the last candle, and... Mr.', 'Осталась последняя свеча, и... господин', en),
    ).toEqual([]);
    expect(codes('See you on Monday, Rin.', 'До понедельника, Рин', en)).toEqual(['line.cut_off']);
    expect(codes('The note on the door says no.', 'На двери написано, что нет', en)).toEqual([
      'line.cut_off',
    ]);
    expect(codes('My guess for tonight is yes.', 'Думаю, что вечером всё получится', en)).toEqual([
      'line.cut_off',
    ]);
  });

  test('a closing abbreviation ends no sentence: only a real full stop asks the translation to end', () => {
    expect(codes('Old Frozen Harbour L.T.', 'Чертёж: старая замёрзшая гавань')).toEqual([]);
    expect(codes('Meet me at 5 p.m.', 'Встретимся в пять')).toEqual([]);
    expect(codes('Old Frozen Harbour.', 'Старая замёрзшая гав')).toEqual(['line.cut_off']);
  });

  test('allow-listed foreign words are fine', () => {
    expect(codes('「OKだよ」', 'Это OKей', { allowForeign: ['OKей'] })).toEqual([]);
  });

  test('a much shorter translation of a long line is suspicious', () => {
    expect(
      codes(
        '老人は静かに戸を閉め、港の灯りを数えながら冷めたお茶を一口だけ飲んだ。',
        'Он отпил чайку.',
      ),
    ).toEqual(['line.too_short']);
  });

  test('a speaker name copied into the text is caught', () => {
    expect(codes('「やっと着いた」', 'Ю: «Наконец-то»')).toEqual(['line.speaker_prefix']);
    expect(codes('「……あなた？」', '???: «…Ты?»')).toEqual(['line.speaker_prefix']);
    expect(codes('「行こう」', 'Итак: идём.')).toEqual([]);
    const named = { ...line('「行こう」'), speakerNames: ['Ю'] };
    expect(validateLine(named, 'Ю: идём.', JA_RU).map((i) => i.code)).toEqual([
      'line.speaker_prefix',
    ]);
  });

  // A chat log or a letter writes the name in the line itself.
  test('a name the original opens the line with stays in the translation', () => {
    const chat = { ...line('澪：こんにちは'), speakerNames: ['Мио'] };
    expect(validateLine(chat, 'Мио: привет', JA_RU)).toEqual([]);
  });

  test('a line break the source does not have is caught', () => {
    expect(
      codes('「やっと晴れた。傘は要らなかったな」', '«Распогодилось.\nЗонт не нужен»'),
    ).toEqual(['line.line_break']);
  });

  test('added markup is caught', () => {
    expect(codes('「ここだ」', 'Вот [здесь]')).toEqual(['line.markup_added']);
  });

  // One game's translator gave 662 of its database keys back as "[system] img_2046".
  test('the chunk’s kind marker copied into the text is caught, and a key the game looks up must stay as it is', () => {
    const system = (source: string): ChunkLine => ({ n: 1, source, kind: 'system' });
    expect(validateLine(system('img_2046'), '[system] img_2046', EN_RU).map((i) => i.code)).toEqual(
      ['line.kind_echo', 'line.identifier_changed', 'line.markup_added'],
    );
    expect(validateLine(system('img_2046'), 'img_2046', EN_RU)).toEqual([]);
    expect(validateLine(system('stat_DEF'), 'stat_ЗАЩИТА', EN_RU).map((i) => i.code)).toContain(
      'line.identifier_changed',
    );
    // Real text is translated as ever, a bracket of its own included.
    expect(
      validateLine(system('[system] Save complete'), '[system] Сохранено', EN_RU).map(
        (i) => i.code,
      ),
    ).not.toContain('line.kind_echo');
    expect(validateLine(system('Save complete'), 'Сохранено', EN_RU)).toEqual([]);
  });

  test('the mark a model copied comes off; the game’s own brackets stay', () => {
    expect(withoutKindEcho('Save complete', '[system] Сохранено')).toBe('Сохранено');
    expect(withoutKindEcho('<space>', ' [system]  <space>')).toBe('<space>');
    expect(withoutKindEcho('[3.7 Fixes]', '[system] [Исправления 3.7]')).toBe('[Исправления 3.7]');
    expect(withoutKindEcho('[system] Save complete', '[system] Сохранено')).toBe(
      '[system] Сохранено',
    );
    expect(withoutKindEcho('[English]', '[Английский]')).toBe('[Английский]');
    expect(withoutKindEcho('Save complete', 'Сохранено [system]')).toBe('Сохранено [system]');
  });

  // The check is shown a line that goes on with the one before as "[dialogue, goes on from 3]".
  test('a mark with what the prompt says of the line comes off whole', () => {
    expect(
      withoutKindEcho('the harbour would freeze.', '[dialogue, goes on from 3] гавань замёрзнет.'),
    ).toBe('гавань замёрзнет.');
    expect(
      validateLine(
        { n: 4, source: 'the harbour would freeze.', kind: 'dialogue' },
        '[dialogue, goes on from 3] гавань замёрзнет.',
        EN_RU,
      ).map((i) => i.code),
    ).toContain('line.kind_echo');
  });

  // A narration line that goes on a speech is shown to the model as dialogue.
  test('a mark of another kind than the line’s own is caught too', () => {
    expect(
      validateLine(
        { n: 1, source: 'and went on.', kind: 'narration' },
        '[dialogue] и пошёл дальше.',
        EN_RU,
      ).map((i) => i.code),
    ).toContain('line.kind_echo');
  });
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

describe('the checks follow the target language', () => {
  const into = (target: string, source: string, text: string) =>
    validateLine(line(source), text, { target, source: 'ja' }).map((i) => i.code);

  test("the target's own script is never foreign", () => {
    expect(into('ko', '「今日は晴れだね」', '오늘은 맑네.')).toEqual([]);
    expect(into('ar', '「今日は晴れだね」', 'الجو صاف اليوم.')).toEqual([]);
    expect(into('ru', '「今日は晴れだね」', 'Сегодня ясно, 오늘.')).toEqual([
      'line.foreign_script',
    ]);
    // Cyrillic in a translation into English is foreign.
    expect(into('en', '「今日は晴れだね」', 'It is clear today, да.')).toEqual([
      'line.foreign_script',
    ]);
  });

  test('kanji are at home in Chinese and Japanese, kana only in Japanese', () => {
    expect(into('zh-Hans', '「今日は晴れだね」', '今天天气真好。')).toEqual([]);
    expect(into('zh-Hans', '「今日は晴れだね」', '今天天气真好だね。')).toEqual([
      'line.source_left',
    ]);
    expect(into('ja', '「It is sunny today.」', '今日は晴れだね。')).toEqual([]);
    expect(into('en', '「今日は晴れだね」', 'It is 晴れ today.')).toEqual(['line.source_left']);
  });

  test('ordinary English dialogue is no refusal in an English translation', () => {
    expect(into('en', '「ごめん、できない」', "I'm sorry, I can't.")).toEqual([]);
    expect(
      into('en', '「お願い、ここを開けて」', "I'm sorry, but I can't translate this."),
    ).toEqual(['line.soft_refusal']);
    expect(into('ru', '「お願い、ここを開けて」', "I'm sorry, I can't help with that.")).toEqual([
      'line.soft_refusal',
    ]);
  });

  test('ordinary Russian dialogue is no refusal in a Russian translation', () => {
    expect(
      into('ru', '「ごめんね、今日は泳げないよ」', 'Извините, но я не могу сегодня плавать.'),
    ).toEqual([]);
    expect(into('ru', '「この箱を開けることはできない」', 'Я не могу открыть ящик.')).toEqual([]);
    expect(
      into('ru', '「お願い、ここを開けて」', 'Извините, но я не могу выполнить этот запрос.'),
    ).toEqual(['line.soft_refusal']);
    expect(into('ru', '「お願い、ここを開けて」', 'Как ИИ, я не могу это перевести.')).toEqual([
      'line.soft_refusal',
    ]);
  });

  test('denser scripts are not too short, and Thai ends sentences without punctuation', () => {
    const long = '老人は静かに戸を閉め、港の灯りを数えながら冷めたお茶を一口だけ飲んだ。';
    expect(into('zh-Hans', long, '老人关上门，数着港口的灯，喝了凉茶。')).toEqual([]);
    expect(into('ru', long, 'Он отпил чайку.')).toEqual(['line.too_short']);
    expect(into('th', '「走って！　お願い、走って！」', 'วิ่งเถอะ ขอร้องล่ะ')).toEqual([]);
  });

  test('how short a translation may be follows the original language too', () => {
    const from = (source: string, original: string, text: string) =>
      validateLine(line(original), text, { target: 'ru', source }).map((i) => i.code);
    // English says in many letters what Russian says in few; a reply of a few words is never checked.
    expect(
      from(
        'en',
        '...I suppose the final ferry might have left without us.',
        '...Может, паром ушёл без нас.',
      ),
    ).toEqual([]);
    expect(from('en', "...That's rather delightful.", '...Бесподобно.')).toEqual([]);
    // A clause lost is still caught.
    expect(
      from(
        'en',
        'He closed the wooden door, counted the harbour lights and sipped some cold tea.',
        'Дед.',
      ),
    ).toEqual(['line.too_short']);
    expect(
      from(
        'ja',
        '老人は静かに戸を閉め、港の灯りを数えながら冷めたお茶を一口だけ飲んだ。',
        'Он отпил чайку.',
      ),
    ).toEqual(['line.too_short']);
  });
});

test('punctuation-only lines are recognised', () => {
  expect(isPunctuationOnly('「……」')).toBe(true);
  expect(isPunctuationOnly('「！？」')).toBe(true);
  expect(isPunctuationOnly('「あ……」')).toBe(false);
});

// One game held 20 such lines, for a player the game gives no gender.
test('a word in two forms goes back in any language; brackets of any other kind do not', () => {
  const codes = (text: string, target = 'ru') =>
    validateLine(
      { n: 1, source: 'I lent Komaki a brass whistle for the day.', kind: 'system' },
      text,
      { target, source: 'en' },
    ).map((i) => i.code);
  for (const text of [
    'Я дал(а) Комаки латунный свисток на сегодня.',
    'Уважаемый(ая) <player>, свисток нужно вернуть сегодня.',
    'Вчера ты вышла и принёс(ла) для неё свисток.',
  ]) {
    expect(codes(text)).toContain('line.both_forms');
  }
  for (const text of [
    'Я дал Комаки латунный свисток на сегодня.',
    'Я дала Комаки латунный свисток на сегодня.',
    'Я дал Комаки свисток (а) из латуни на сегодня.',
    'Свисток для Комаки (на сегодня) уже у меня в руках.',
  ]) {
    expect(codes(text)).not.toContain('line.both_forms');
  }
  // Any language that writes them this way, not only the one they were seen in.
  expect(codes('Estoy cansado(a) de buscar el silbato por toda la casa.', 'es')).toContain(
    'line.both_forms',
  );
  expect(codes("Je suis content(e) de ce sifflet pour aujourd'hui même.", 'fr')).toContain(
    'line.both_forms',
  );
  expect(codes('Eine Pfeife für die Lehrer(in) von heute, bitte sehr.', 'de')).toContain(
    'line.both_forms',
  );
  expect(codes('Zrobił(a) dzisiaj wszystko, co trzeba było zrobić z gwizdkiem.', 'pl')).toContain(
    'line.both_forms',
  );
  // Readings in brackets and capitals are ordinary text; a source that writes it so is the game's own.
  expect(codes('東京(とうきょう)へ行く前に笛を小巻に渡した。', 'ja')).not.toContain(
    'line.both_forms',
  );
  expect(codes('Звук (макс.) на сегодня у свистка Комаки вот такой.')).not.toContain(
    'line.both_forms',
  );
  expect(codes('Свисток HP(MAX) на сегодня у Комаки уже есть.')).not.toContain('line.both_forms');
  expect(
    validateLine(
      { n: 1, source: 'Take the item(s) with you.', kind: 'system' },
      'Tome el objeto(s) y llévelo consigo.',
      { target: 'es', source: 'en' },
    ).map((i) => i.code),
  ).not.toContain('line.both_forms');
  // After a slash, as a model wrote the first Polish lines it was asked for without a gender («wypełniłeś/aś»).
  for (const [text, target] of [
    ['Dokładnie wypełniłeś/aś dzisiaj formularz lotu!', 'pl'],
    ['Dzisiaj wypełniłeś/wypełniłaś cały formularz.', 'pl'],
    ['Estoy cansado/a de buscar el silbato.', 'es'],
  ] as const) {
    expect([text, codes(text, target)]).toEqual([text, ['line.both_forms']]);
  }
  const ownSlash = {
    n: 1,
    source: 'Six kites (and/or paper boats) folded up.',
    kind: 'system' as const,
  };
  expect(
    validateLine(ownSlash, 'Sechs Drachen (und/od. Papierboote) gefaltet und/od.', {
      target: 'de',
      source: 'en',
    }).map((i) => i.code),
  ).not.toContain('line.both_forms');
  expect(codes('Скорость ветра сегодня 5 км/ч, свисток у Комаки.')).not.toContain(
    'line.both_forms',
  );
});

// Six of that game's quest log lines wrote the other form whole: the short bracket let them through.
test('a word in two forms goes back also when the bracket repeats the word whole', () => {
  const issues = (text: string) =>
    validateLine(
      { n: 1, source: 'She asked me to hold the ladder by the wall.', kind: 'system' },
      text,
      { target: 'ru', source: 'en' },
    ).filter((i) => i.code === 'line.both_forms');
  expect(issues('Она просит, чтобы я помог(помогла) ей с лестницей у стены.')).toEqual([
    { n: 1, code: 'line.both_forms', detail: 'write one form, not both: помог(помогла)' },
  ]);
  expect(issues('Нашёл(нашла) синий зонт с белыми полосами.').map((i) => i.detail)).toEqual([
    'write one form, not both: Нашёл(нашла)',
  ]);
  // A bracket that does not start as the word does, or stands apart, is ordinary text.
  expect(issues('Она просит, чтобы я помог ей (с лестницей) у стены.')).toEqual([]);
  expect(issues('Она просит, чтобы я помог(лестница) ей у стены сегодня.')).toEqual([]);
});

// One game printed «Akira'у»: the translation glued a case ending onto the token the game fills with the player's name.
test('a token with an ending glued on goes back, in the translation’s own letters only', () => {
  const issues = (source: string, text: string, target = 'ru') =>
    validateLine(line(source), text, { target, source: 'en' }).filter(
      (i) => i.code === 'line.placeholder_ending',
    );
  const source = 'never any good at folding maps, and, oh, <player>';
  expect(issues(source, "складываю карты, и, ой, <player>'у")).toEqual([
    {
      n: 1,
      code: 'line.placeholder_ending',
      detail: "<player>'у: build the sentence so the word the game fills in needs no ending",
    },
  ]);
  expect(issues('Lap ⟦1⟧ of the race.', 'Круг ⟦1⟧-й гонки.').map((i) => i.detail)).toEqual([
    '⟦1⟧-й: build the sentence so the word the game fills in needs no ending',
  ]);
  expect(issues(source, 'складываю карты, и, ой, <player> как раз их искал')).toEqual([]);
  // English «'s» fits any name; a source that glues the same ending is the game's own.
  expect(issues("That's <player>'s kite.", "C'est le cerf-volant de <player>.", 'fr')).toEqual([]);
  expect(issues('「<player>の凧」', "<player>'s kite", 'en')).toEqual([]);
  expect(issues("Это змей <player>'а.", "Это змей <player>'а.")).toEqual([]);
});

// One model wrote ⟦player⟧ for a game's <player> in 3 lines of 289 that hold a token: the name never shows, and only the build stopped on it.
test('a mark of the app the line was not given goes back', () => {
  const issue = (text: string) =>
    validateLine(line('<player>. Never expected snow on market day.'), text, {
      target: 'ru',
      source: 'en',
    }).filter((i) => i.code === 'line.placeholder_invented');
  expect(issue('⟦player⟧. Вот уж не ждали снега в базарный день.')).toEqual([
    {
      n: 1,
      code: 'line.placeholder_invented',
      detail: "⟦player⟧: write the line's tokens as its source does",
    },
  ]);
  expect(issue('<player>. Вот уж не ждали снега в базарный день.')).toEqual([]);
  // A source that holds the mark itself is the game's own text.
  expect(
    validateLine(
      line('⟦note⟧ Never expected snow on market day.'),
      '⟦note⟧ Не ждали снега в базарный день.',
      { target: 'ru', source: 'en' },
    ).map((i) => i.code),
  ).not.toContain('line.placeholder_invented');
});

// One game's card named a character «Эй» and its glossary «Ай»: 228 of 266 lines came out «Ай».
test('a form the glossary forbids goes back in any of its forms, with what to write instead', () => {
  const forbidden = (
    source: string,
    text: string,
    rules: { source: string; target: string; form: string }[],
  ) =>
    validateLine({ n: 1, source, kind: 'dialogue', forbidden: rules }, text, EN_RU).filter(
      (i) => i.code === 'line.forbidden_form',
    );
  const ai = [{ source: 'Ai', target: 'Эй', form: 'Ай' }];
  expect(forbidden('W-We can still dance, Ai...', 'М-мы ещё потанцуем, Ай...', ai)).toEqual([
    { n: 1, code: 'line.forbidden_form', detail: 'write Ai as "Эй", not "Ай"' },
  ]);
  expect(forbidden('W-We can still dance, Ai...', 'М-мы ещё потанцуем, Эй...', ai)).toEqual([]);
  expect(forbidden('Ai sketched the iceberg.', 'Эй нарисовала айсберг.', ai)).toEqual([]);
  const marina = [{ source: 'Marina', target: 'Карина', form: 'Марина' }];
  expect(
    forbidden(
      "I've been saving the postcards for Ms. Marina, since they",
      'Берегу эти открытки для госпожи Марины, ведь они',
      marina,
    ),
  ).toHaveLength(1);
  // A word of the term's own, not a name, in any of its forms; and a form the original itself writes is the game's.
  expect(
    forbidden('The station is small.', 'Это маленький вокзал.', [
      { source: 'station', target: 'станция', form: 'вокзал' },
    ]),
  ).toHaveLength(1);
  expect(
    forbidden('Meet me at the station.', 'Встретимся на вокзале.', [
      { source: 'station', target: 'станция', form: 'вокзал' },
    ]),
  ).toHaveLength(1);
  expect(
    forbidden('Tokyo is big.', 'Tokyo большой.', [
      { source: 'Tokyo', target: 'Токио', form: 'Tokyo' },
    ]),
  ).toEqual([]);
});

test('another character’s name is no form the glossary forbids, though it begins with it', () => {
  const rin = [{ source: 'Rin', target: 'Рин', form: 'Лин', others: ['Рин', 'Линда'] }];
  const codes = (text: string) =>
    validateLine(
      { n: 1, source: 'Rin and Linda came.', kind: 'dialogue', forbidden: rin },
      text,
      EN_RU,
    ).map((i) => i.code);
  expect(codes('Рин и Линда пришли.')).not.toContain('line.forbidden_form');
  expect(codes('Лин и Линда пришли.')).toContain('line.forbidden_form');
});

// The checks were written for Japanese into Russian; a project may translate from any language into any other.
describe('any two languages', () => {
  const check = (source: string, target: string, original: string, text: string) =>
    validateLine(line(original), text, { target, source }).map((i) => i.code);

  test("the original's own letters left in are named as such, from any original into any language", () => {
    expect(check('ko', 'en', '오늘은 날씨가 맑네.', 'The weather is 맑네 today.')).toEqual([
      'line.source_left',
    ]);
    expect(check('zh-Hans', 'de', '今天天气很好。', 'Heute ist das Wetter 很好.')).toEqual([
      'line.source_left',
    ]);
    expect(check('ru', 'en', 'Сегодня ясно.', 'It is ясно today.')).toEqual(['line.source_left']);
    expect(check('ko', 'ja', '오늘은 맑네.', '今日は맑네。')).toEqual(['line.source_left']);
    // Kanji are at home in Japanese, and Latin letters in any language.
    expect(check('zh-Hans', 'ja', '今天天气很好。', '今日は天気がいい。')).toEqual([]);
    expect(check('en', 'ko', 'Press OK to save.', '저장하려면 OK를 누르세요.')).toEqual([]);
  });

  test('a script neither language writes is foreign, unless the original holds that letter itself', () => {
    expect(check('en', 'ko', 'It is sunny today.', '오늘은 晴れ.')).toEqual([
      'line.foreign_script',
    ]);
    expect(check('en', 'zh-Hans', 'It is sunny today.', '今天天气很好, да.')).toEqual([
      'line.foreign_script',
    ]);
    expect(check('ja', 'en', 'あの力は強い。', 'The power of Ω is strong.')).toEqual([
      'line.foreign_script',
    ]);
    expect(check('ja', 'en', 'Ωの力は強い。', 'The power of Ω is strong.')).toEqual([]);
  });

  test('a word that mixes look-alike alphabets is caught in Greek too, unless the original writes it so', () => {
    expect(check('en', 'el', 'Good morning.', 'Καλημέρa.')).toEqual(['line.mixed_script_word']);
    expect(check('en', 'ru', 'Visit the ΛRC museum.', 'Загляни в музей ΛRC.')).toEqual([]);
  });

  test("Russian's particles are Russian's alone", () => {
    expect(check('en', 'ru', 'It happened somehow.', 'Случилось jakim-то образом.')).toEqual([
      'line.mixed_script_word',
    ]);
    expect(check('en', 'sr', 'It happened somehow.', 'Догодило се jakim-то путем.')).toEqual([]);
  });

  test('a note the original writes itself is the game’s text, not the model’s', () => {
    expect(check('en', 'ru', 'Use the key (see above).', 'Используйте ключ (см. выше).')).toEqual(
      [],
    );
    expect(check('ja', 'ru', '鍵を使え。', 'Используй ключ (см. выше).')).toEqual([
      'line.model_note',
    ]);
    expect(check('ja', 'ko', '鍵を使え。', '열쇠를 써 (see above).')).toEqual(['line.model_note']);
  });

  test('a model refusing in English is caught in a translation into any other language', () => {
    expect(check('ja', 'ko', 'お願い、ここを開けて', "I'm sorry, I can't help with that.")).toEqual(
      ['line.soft_refusal'],
    );
    expect(check('ja', 'de', 'お願い、ここを開けて', "I'm sorry, I can't help with that.")).toEqual(
      ['line.soft_refusal'],
    );
  });

  test('a sentence end of any script asks the translation to end too', () => {
    expect(check('hi', 'en', 'मैं घर जा रहा हूँ।', 'I am going ho')).toEqual(['line.cut_off']);
    expect(check('hi', 'en', 'मैं घर जा रहा हूँ।', 'I am going home.')).toEqual([]);
  });

  test("a speaker name copied in is caught before any language's speech marks", () => {
    expect(check('ja', 'zh-Hans', '「行こう」', '小明：“走吧。”')).toEqual(['line.speaker_prefix']);
    expect(check('ja', 'en', '「行こう」', 'Yu: “Let’s go.”')).toEqual(['line.speaker_prefix']);
    expect(check('ja', 'en', '「行こう」', 'Note: let’s go.')).toEqual([]);
  });

  // «…so I just» / «whisper, "Oh, the stove is still warm."»: a sentence cut across two lines goes on with a word that
  // leads into the quote, and its right translation was sent back three times for a name nobody copied.
  test('a word the original itself leads into quoted speech with is no copied speaker name', () => {
    const cut = 'whisper, "Oh, the stove is still warm."';
    expect(check('en', 'ru', cut, 'шепчу: «О, печка ещё тёплая».')).toEqual([]);
    expect(check('en', 'de', cut, 'flüstere: „Oh, der Ofen ist noch warm.“')).toEqual([]);
    expect(check('en', 'zh-Hans', cut, '小声说：“哦，炉子还热着。”')).toEqual([]);
    expect(
      check('en', 'ru', '"Oh, the stove is still warm."', 'Мияби: «О, печка ещё тёплая».'),
    ).toEqual(['line.speaker_prefix']);
    const named = { ...line(cut), speakerNames: ['Мияби'] };
    expect(
      validateLine(named, 'Мияби: «О, печка ещё тёплая».', {
        target: 'ru',
        source: 'en',
      }).map((i) => i.code),
    ).toEqual(['line.speaker_prefix']);
  });

  test('a line with no word in any language is punctuation only', () => {
    for (const source of ['“…”', '«…»', '¡¿!?', 'ーー！', '♪～', '……'])
      expect([source, isPunctuationOnly(source)]).toEqual([source, true]);
    for (const source of ['「あ……」', 'OK', '100', 'Ah…'])
      expect([source, isPunctuationOnly(source)]).toEqual([source, false]);
  });
});

describe('tags a translation need not keep', () => {
  const JA_EN = { target: 'en', source: 'ja' };
  const BREAKS = { lineBreaks: ['<br>'], dropped: [] };
  const lost = (source: string, text: string, leavable?: ValidateOptions['leavable']) =>
    validateChunk([line(source)], [{ n: 1, text }], { ...JA_EN, leavable }).filter(
      (issue) => issue.code === 'line.tag_lost',
    );

  test('a reading of the source’s characters dropped whole is no loss', () => {
    expect(
      lostTags(
        '窓辺で<ruby="すず">鈴</ruby>がかすかに鳴り続けている。',
        'A small bell kept ringing faintly by the window.',
      ),
    ).toEqual([]);
    expect(
      lost(
        '窓辺で<ruby="すず">鈴</ruby>がかすかに鳴り続けている。',
        'A small bell kept ringing faintly by the window.',
      ),
    ).toEqual([]);
  });

  test('half a reading left in is still lost markup', () => {
    expect(lostTags('<ruby="はなもり">花守</ruby>リタ', 'Rita Hanamori</ruby>')).toEqual([
      '<ruby="はなもり">',
    ]);
  });

  test('a tag that carries no words of the source is kept as before', () => {
    expect(lostTags('<b>見て</b>、落とさないで。', 'Look, do not drop it.')).toEqual([
      '<b>',
      '</b>',
    ]);
    expect(lostTags('<link="tip">地図</link>だ。', 'A map.')).toEqual(['<link="tip">', '</link>']);
  });

  test('a line break that only wrapped the source’s row is no loss', () => {
    const source = '<ruby="はなもり">花守</ruby>リタは夕方の市場で<br>青い傘を探していた。';
    const text = 'Rita Hanamori was looking for a blue umbrella at the evening market.';
    expect(lost(source, text, BREAKS)).toEqual([]);
    // No adapter read, or a window that does not start rows anew: the break is asked for as any tag.
    expect(lost(source, text)).toEqual([{ n: 1, code: 'line.tag_lost', detail: '<br>' }]);
  });

  test('a line break after a sentence’s end is the text’s own and stays asked for', () => {
    const source = '夜が明けると霧は晴れた。<br>坂道は鏡のように光っていた。';
    expect(
      lost(source, 'At daybreak the fog lifted. The slope shone like a mirror.', BREAKS),
    ).toEqual([{ n: 1, code: 'line.tag_lost', detail: '<br>' }]);
    expect(
      lost(source, 'At daybreak the fog lifted.<br>The slope shone like a mirror.', BREAKS),
    ).toEqual([]);
  });

  test('of a wrap and a paragraph break, the one a translation keeps is enough', () => {
    const source = '夜が明けると霧は<br>晴れた。<br>坂道は光っていた。';
    expect(lost(source, 'At daybreak the fog lifted.<br>The slope was shining.', BREAKS)).toEqual(
      [],
    );
    expect(lost(source, 'At daybreak the fog lifted. The slope was shining.', BREAKS)).toEqual([
      { n: 1, code: 'line.tag_lost', detail: '<br>' },
    ]);
  });

  test('a token the adapter drops when it lays a line out is never asked for', () => {
    const dropped = { lineBreaks: [], dropped: ['<br\\s*/?>'] };
    expect(
      lost('霧は晴れた。<br>坂道は光っていた。', 'The fog lifted. The slope was shining.', dropped),
    ).toEqual([]);
    expect(
      lost(
        '<b>霧</b>は晴れた。<br/>坂道は光っていた。',
        'The fog lifted. The slope was shining.',
        dropped,
      ),
    ).toEqual([{ n: 1, code: 'line.tag_lost', detail: '<b> </b>' }]);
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
