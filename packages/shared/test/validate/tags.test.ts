import { describe, expect, test } from 'vitest';
import type { ChunkLine, ValidateOptions } from '../../src/types/validate/chunk.ts';
import { validateChunk } from '../../src/validate/chunk.ts';
import { lostTags } from '../../src/validate/tags.ts';

const line = (source: string, n = 1): ChunkLine => ({ n, source, kind: 'dialogue' });
const JA_RU = { target: 'ru', source: 'ja' };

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
