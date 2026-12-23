import { describe, expect, test } from 'vitest';
import type { ChunkLine, ValidateOptions } from '../../../src/types/validate/chunk.ts';
import { isPunctuationOnly, validateLine, withoutKindEcho } from '../../../src/validate/line.ts';

const line = (source: string, n = 1): ChunkLine => ({ n, source, kind: 'dialogue' });
// Most lines here are Japanese, translated into Russian; each check is given both languages.
const JA_RU = { target: 'ru', source: 'ja' };
const EN_RU = { target: 'ru', source: 'en' };
const codes = (source: string, text: string, opts: Partial<ValidateOptions> = {}) =>
  validateLine(line(source), text, { ...JA_RU, ...opts }).map((i) => i.code);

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
