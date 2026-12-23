import { describe, expect, test } from 'vitest';
import { applyTypography } from '../../src/typography/index.ts';

// Most samples are a translation into Russian; the target is always given.
const t = (text: string, kind = 'narration', opts = {}) =>
  applyTypography(text, kind, { target: 'ru', ...opts }).text;

describe('dialogue brackets', () => {
  test.each([
    ['«Наконец-то добрался».', 'Наконец-то добрался.'],
    ['«Правда?».', 'Правда?'],
    ['«Наконец-то добрался»', 'Наконец-то добрался'],
    ['「Привет」', 'Привет'],
    ['«Он сказал „нет“»', 'Он сказал „нет“'],
    ['«Раз» и «два»', '«Раз» и «два»'],
  ])('remove: %s', (input, expected) => {
    expect(t(input, 'dialogue')).toBe(expected);
  });

  test('guillemets mode normalises to «»', () => {
    expect(t('「Привет」', 'dialogue', { dialogueBrackets: 'guillemets' })).toBe('«Привет»');
  });

  test('narration keeps its quotes', () => {
    expect(t('«Привет»', 'narration')).toBe('«Привет»');
  });

  test('two quotations that open and close with the same mark are no pair around the line', () => {
    const into = (target: string, text: string, opts = {}) =>
      applyTypography(text, 'dialogue', { target, ...opts }).text;
    expect(into('sv', '”Hej”, sa han. ”Kom”')).toBe('”Hej”, sa han. ”Kom”');
    const ascii = (c: string) => c.charCodeAt(0) < 128;
    expect(into('ru', '"Da", skazal on. "Idem"', { canEncode: ascii })).toBe(
      '"Da", skazal on. "Idem"',
    );
    expect(into('sv', '”Kom hit”')).toBe('Kom hit');
  });
});

describe('quotes', () => {
  test.each([
    ['Он прочёл 『Медную лодку』 вслух.', 'Он прочёл „Медную лодку“ вслух.'],
    ['Табличка «Закрыто» висела.', 'Табличка «Закрыто» висела.'],
    ['Он сказал "привет" и ушёл.', 'Он сказал «привет» и ушёл.'],
    ['«Он сказал "нет"»', '«Он сказал „нет“»'],
    ['Один " непарный', 'Один " непарный'],
  ])('%s', (input, expected) => {
    expect(t(input)).toBe(expected);
  });

  test('falls back when the target encoding has no guillemets', () => {
    const ascii = (c: string) => c.charCodeAt(0) < 128;
    expect(t('Он сказал 「привет」.', 'narration', { canEncode: ascii })).toBe(
      'Он сказал "привет".',
    );
  });
});

describe('ellipsis, dashes, punctuation', () => {
  test.each([
    ['Ну……', 'Ну...'],
    ['Ну…', 'Ну...'],
    ['Ну・・・', 'Ну...'],
    ['Ну....', 'Ну...'],
    ['Ну..', 'Ну...'],
    ['Правда?..', 'Правда?..'],
    ['Стой!..', 'Стой!..'],
    ['Правда?…', 'Правда?..'],
    ['Стой!…', 'Стой!..'],
    // A run of … and dots is one ellipsis.
    ['Постой….', 'Постой...'],
    ['Ну…...', 'Ну...'],
    ['Правда?….', 'Правда?..'],
    ['Это――конец', 'Это—конец'],
    ['Да - нет', 'Да — нет'],
    ['Что！？', 'Что?!'],
    ['Правда!?', 'Правда?!'],
    // A run of marks is ordered as a whole, not one pair at a time.
    ['Что!!?', 'Что?!!'],
    ['Чегоооо!!!?', 'Чегоооо?!!!'],
    ['Да!?!?', 'Да??!!'],
    ['Ах～', 'Ах~'],
    ['Слово ,  и  ещё !', 'Слово, и ещё!'],
  ])('%s', (input, expected) => {
    expect(t(input)).toBe(expected);
  });
});

describe('homoglyphs', () => {
  test('Latin look-alikes inside a Cyrillic word are fixed', () => {
    expect(t('Он пришёл дoмой')).toBe('Он пришёл домой');
  });
  test('real Latin words stay', () => {
    expect(t('Он открыл iPhone')).toBe('Он открыл iPhone');
  });
  test('allow-listed mixed words stay', () => {
    expect(t('Это OKей', 'narration', { allowMixed: ['OKей'] })).toBe('Это OKей');
  });
});

describe('idempotence', () => {
  const samples = [
    '«Ну…… "это" конец!?»',
    '「Он прочёл 『книгу』 ―― и ушёл・・・」',
    'Слово ,  ещё ..  и дoм～',
    '«Раз» и «два»',
    'Правда?..',
    'Правда?… Стой!…',
    'Что!!?',
    'Да!?!?',
    // The hyphen opens the line once the quotes are taken off.
    '«- Привет»',
    '',
  ];
  for (const kind of ['dialogue', 'narration']) {
    test.each(samples)(`${kind}: %s`, (input) => {
      const once = t(input, kind);
      expect(t(once, kind)).toBe(once);
    });
  }
});

// The spaces rule ran after the rules for runs of marks, and joined two runs:
// «? ...А» became «?...А», which the next pass read as «?..А» (25 real answers).
describe('a space between two marks', () => {
  const real: [kind: string, raw: string, source: string, once: string][] = [
    ['dialogue', 'О! ...Готово!', 'Oh! ...Done!', 'О! ...Готово!'],
    [
      'dialogue',
      'на крыше? ...Там же совсем скользко, верно?',
      "the roof? ...It's awfully slippery up there, no?",
      'на крыше? ...Там же совсем скользко, верно?',
    ],
    [
      'dialogue',
      'Э?! ……Рисовать — можно.',
      '「ハッ？！{br}……お絵かきはいいよ。」',
      'Э?! ...Рисовать — можно.',
    ],
    [
      'dialogue',
      '«До маяка тоже не доехать. ………… ……Маяка?»',
      '「トウダイまでも行かねーよ。{br}…………。{br}……トウダイ？」',
      'До маяка тоже не доехать. ... ...Маяка?',
    ],
    [
      'dialogue',
      'зонта... ...А дождь так и не начался.',
      '...But the rain never came.',
      'зонта... ...А дождь так и не начался.',
    ],
    [
      'dialogue',
      '<strong>По  дож...  ...!</strong>',
      '<strong>Ho  ldo...  ...!</strong>',
      '<strong>По  дож...  ...!</strong>',
    ],
    ['system', '… …', '… …', '... ...'],
  ];
  test.each(real)('%s: %s', (kind, raw, source, expected) => {
    const once = t(raw, kind, { source });
    expect(once).toBe(expected);
    expect(t(once, kind, { source })).toBe(once);
  });

  test('the !!!? kind: marks a space keeps apart are not one run to put in order', () => {
    expect(t('Чего!!! ?Да')).toBe('Чего!!! ?Да');
    expect(t('Чего!!!?')).toBe('Чего?!!!');
  });

  test('every run of marks, spaces and words settles in one pass, in every language', () => {
    const pieces = ['Да', ' ', '!', '?', '.', '…'];
    let texts = [''];
    for (let length = 0; length < 4; length++)
      texts = [...texts, ...texts.flatMap((text) => pieces.map((piece) => text + piece))];
    for (const target of ['ru', 'en', 'fr', 'uk', 'ko', 'zh-Hans']) {
      const unsettled = [...new Set(texts)].filter((text) => {
        const once = applyTypography(`Ну${text}Да`, 'dialogue', { target }).text;
        return applyTypography(once, 'dialogue', { target }).text !== once;
      });
      expect([target, unsettled]).toEqual([target, []]);
    }
  });

  test('a space before a mark after a word still goes', () => {
    expect(t('Ну ...')).toBe('Ну...');
    expect(t('Что ?!')).toBe('Что?!');
    expect(t('Слово , и ещё !')).toBe('Слово, и ещё!');
  });
});

test('changes are reported per rule', () => {
  const { changes } = applyTypography('«Ну……»', 'dialogue', { target: 'ru' });
  expect(changes.map((c) => c.rule)).toEqual(['ellipsis', 'dialogue-brackets']);
});

describe('the rules follow the target language', () => {
  const into = (target: string, text: string, kind = 'narration', opts = {}) =>
    applyTypography(text, kind, { target, ...opts }).text;

  test("quotes are the language's own", () => {
    expect(into('en', 'He read 『Copper Boat』 and said 「hi」.')).toBe(
      'He read ‘Copper Boat’ and said “hi”.',
    );
    expect(into('en', 'He said "no" and left.')).toBe('He said “no” and left.');
    expect(into('de', 'Er sagte "nein" und ging.')).toBe('Er sagte „nein“ und ging.');
    expect(into('zh-Hans', '他说「不」。')).toBe('他说“不”。');
    expect(into('en', '「Hello」', 'dialogue', { dialogueBrackets: 'guillemets' })).toBe('“Hello”');
  });

  test('Chinese and Japanese keep their full-width punctuation, ellipses, dashes and brackets', () => {
    expect(into('zh-Hans', '真的吗？！好吧……我知道了——走吧，～')).toBe(
      '真的吗？！好吧……我知道了——走吧，～',
    );
    expect(into('ja', '「本当？」『ええ』……――')).toBe('「本当？」『ええ』……――');
    expect(into('ko', '정말？！')).toBe('정말?!');
  });

  test('the Russian conventions stay Russian', () => {
    expect(into('en', 'Really?.. Wait!?')).toBe('Really?... Wait!?');
    expect(into('ru', 'Правда?.. Стой!?')).toBe('Правда?.. Стой?!');
    // Ukrainian writes them too; Serbian, written in Cyrillic as well, does not.
    expect(into('uk', 'Справді?.. Стій!?')).toBe('Справді?.. Стій?!');
    expect(into('sr', 'Стварно?.. Стани!?')).toBe('Стварно?... Стани!?');
  });

  test('look-alikes go the way of the language', () => {
    // A Cyrillic о and е in an English word, a Latin o in a Russian one.
    expect(into('en', 'He came hоmе')).toBe('He came home');
    expect(into('ru', 'Он пришёл дoмой')).toBe('Он пришёл домой');
    expect(into('zh-Hans', 'hоmе')).toBe('hоmе');
  });

  test("look-alikes are the language's letters, not Russian's", () => {
    // A Latin i in Ukrainian and Kazakh, where і is a letter; Russian has no і for it to become.
    expect(into('uk', 'Мiсто в Українi')).toBe('Місто в Україні');
    expect(into('kk', 'Бiз')).toBe('Біз');
    expect(into('ru', 'Киiв')).toBe('Киiв');
    // A Cyrillic і, ј and ѕ in a Latin word.
    expect(into('en', 'Hіgh jоy, ѕee')).toBe('High joy, see');
    expect(into('sr-Latn', 'Јuče')).toBe('Juče');
  });

  test('spaces around quotes and punctuation as the language sets them', () => {
    expect(into('en', 'He said “ yes ” .')).toBe('He said “yes”.');
    expect(into('en', 'He said “yes” and left')).toBe('He said “yes” and left');
    expect(into('fr', 'Il a dit « oui » ?')).toBe('Il a dit « oui » ?');
  });

  test('every target language is idempotent', () => {
    const samples = [
      '「Он прочёл 『книгу』 ―― и ушёл・・・」',
      'He said "no"…… and left!?',
      '他说「不」——真的吗？！',
      'Er sagte "nein" - und ging.',
      'Правда?… Стой!‥',
      '”Hej”, sa han. ”Kom”',
    ];
    for (const target of ['ru', 'en', 'de', 'fr', 'zh-Hans', 'ja', 'ko', 'sv']) {
      for (const kind of ['dialogue', 'narration']) {
        for (const text of samples) {
          const once = into(target, text, kind);
          expect(into(target, once, kind)).toBe(once);
        }
      }
    }
  });
});

describe('an original laid out with spaces', () => {
  const fix = (source: string, text: string, kind = 'system') =>
    applyTypography(text, kind, { target: 'ru', source }).text;

  test('keeps the layout its translation copied: indentation, columns, a word spaced out, the space before the next row', () => {
    expect(
      fix('  name of every author and the year of release.', '  имя каждого автора и год издания.'),
    ).toBe('  имя каждого автора и год издания.');
    expect(fix('ST   120    DX   40', 'СЛ   120    ЛВ   40')).toBe('СЛ   120    ЛВ   40');
    expect(fix('L  ift it, li   ft .', 'По  дними его, под  ними.', 'dialogue')).toBe(
      'По  дними его, под  ними.',
    );
    expect(
      fix(
        "workshop, we'd finally have some light. ",
        'мастерскую, у нас наконец появится свет. ',
        'dialogue',
      ),
    ).toBe('мастерскую, у нас наконец появится свет. ');
  });

  test('an original without such a layout gets its spaces tidied as before', () => {
    expect(fix('Item list', '  Список  предметов ', 'narration')).toBe('Список предметов');
    expect(fix('  Indented', 'Отступ  тут ,  да ')).toBe('Отступ тут, да');
  });
});

describe('blank lines', () => {
  test('a line of spaces alone is a gap the game draws, and stays as it is', () => {
    for (const kind of ['system', 'dialogue', 'narration'])
      expect(applyTypography(' ', kind, { target: 'ru' })).toEqual({ text: ' ', changes: [] });
    expect(applyTypography('  ', 'system', { target: 'ko' }).text).toBe('  ');
  });
});

// In one game 1,012 dialogue lines came back wrapped in «…», or opened on one
// row and closed on the next, from an original with no quotes at all.
describe('quotes the original does not have', () => {
  const fix = (source: string, text: string, kind = 'dialogue', target = 'ru') =>
    applyTypography(text, kind, { target, source }).text;

  test('are taken off the ends of a line: a pair around it, or half a pair across two rows', () => {
    expect(
      fix(
        'Mom packed three umbrellas again, huh? Nobody told her the',
        '«Мама опять взяла три зонта... Никто ей не сказал, что',
      ),
    ).toBe('Мама опять взяла три зонта... Никто ей не сказал, что');
    expect(fix('rain stopped at noon...', 'дождь кончился к обеду...»')).toBe(
      'дождь кончился к обеду...',
    );
    expect(fix('Sure', '«Ладно»', 'narration')).toBe('Ладно');
    expect(
      fix(
        "We should've told Toru about the broken ladder.",
        '«Надо было сразу сказать Тору про сломанную лестницу.»',
        'narration',
      ),
    ).toBe('Надо было сразу сказать Тору про сломанную лестницу.');
    expect(fix('Soon.', '«Скоро».', 'narration')).toBe('Скоро.');
    expect(fix('We can wait.', '"We can wait."', 'dialogue', 'en')).toBe('We can wait.');
  });

  test('a name the language quotes inside a line stays, and so does every quote the original has', () => {
    expect(fix('Lulu Bakery', 'Пекарня «Лулу»', 'system')).toBe('Пекарня «Лулу»');
    expect(fix('「起きて」', '«Проснись»', 'narration')).toBe('«Проснись»');
    expect(fix('She wrote "later" and slept.', 'Она написала «потом» и уснула.', 'narration')).toBe(
      'Она написала «потом» и уснула.',
    );
    expect(fix("the sailors' boots", 'the sailors’', 'narration', 'en')).toBe('the sailors’');
    // A game may write thoughts in single quotes; an apostrophe inside a word is no quote.
    expect(
      fix(
        "'Where did the lantern go if nobody took it...?'",
        '«Куда делся фонарь, если его никто не брал...?»',
        'narration',
      ),
    ).toBe('«Куда делся фонарь, если его никто не брал...?»');
    expect(fix("Can't we say it's broken?", '«А нельзя сказать, что он сломан?»')).toBe(
      'А нельзя сказать, что он сломан?',
    );
    // Speech, thought and titles in angle brackets and full-width parentheses.
    for (const source of [
      '《明かりはどこへ行ったの》',
      '〈明かりはどこへ行ったの〉',
      '（明かりはどこへ行ったの）',
      '‹Où est la lanterne›',
    ]) {
      expect(fix(source, '«Где фонарь?»', 'narration')).toBe('«Где фонарь?»');
    }
  });

  test('a closing mark another language opens otherwise is judged by every mark that opens it', () => {
    // ” closes “ in English, „ in Polish and ” in Swedish; „ opens a pair closed by “ in German and by ” in Polish.
    expect(fix('This is Lulu.', 'To jest „Lulu”.', 'narration', 'pl')).toBe('To jest „Lulu”.');
    expect(fix('Lulu is a bakery.', '„Lulu” to piekarnia.', 'narration', 'pl')).toBe(
      '„Lulu” to piekarnia.',
    );
    expect(fix('This is Lulu.', 'Det är ”Lulu”.', 'narration', 'sv')).toBe('Det är ”Lulu”.');
    expect(fix('rain stopped at noon...', 'deszcz ustał...”', 'dialogue', 'pl')).toBe(
      'deszcz ustał...',
    );
  });

  test('a doubled opening mark comes off in one pass', () => {
    // 9 of one game's 61,586 raw answers: one « stayed until the next pass.
    expect(fix('ticket after all.', '««ей так и не пригодился.»')).toBe('ей так и не пригодился.');
    expect(fix('you, then who...?', '««тогда кто же...?»')).toBe('тогда кто же...?');
  });

  test('without the original nothing changes, and the rule is idempotent', () => {
    expect(applyTypography('«Да»', 'narration', { target: 'ru' }).text).toBe('«Да»');
    const once = fix('Yeah', '«Да»', 'narration');
    expect(fix('Yeah', once, 'narration')).toBe(once);
  });

  test('a hyphen just inside the quotes taken off is a dash in the first pass', () => {
    expect(fix('- Hi', '«- Привет»', 'narration')).toBe('— Привет');
    expect(applyTypography('«- Привет»', 'narration', { target: 'ru' }).text).toBe('«— Привет»');
  });
});

describe("marks of the original's language", () => {
  test('are taken out before the spaces are tidied and the outer quotes go', () => {
    const options = { target: 'ru', sourceLanguage: 'ja' };
    const { text, changes } = applyTypography('«Да»。', 'dialogue', options);
    expect(text).toBe('Да.');
    expect(changes.map((c) => c.rule)).toEqual(['source-marks', 'dialogue-brackets']);
    expect(t('Она молчала……。', 'narration', { ...options, source: '彼女は黙っていた……。' })).toBe(
      'Она молчала...',
    );
    expect(t('Она пришла 、и дождь кончился 。', 'narration', options)).toBe(
      'Она пришла, и дождь кончился.',
    );
  });

  test('a full stop before an ellipsis is kept apart from it, so one pass settles the line', () => {
    const options = { target: 'ru', sourceLanguage: 'ja' };
    const once = t('Дождь。...Тишина', 'narration', options);
    expect(once).toBe('Дождь. ...Тишина');
    expect(t(once, 'narration', options)).toBe(once);
  });

  test('a Chinese comma gets its space too, but not inside a number', () => {
    const options = { target: 'ru', sourceLanguage: 'zh-Hans' };
    expect(t('Да，дождь。«Потом» он ушёл', 'narration', options)).toBe(
      'Да, дождь. «Потом» он ушёл',
    );
    expect(t('Зонт стоит 1，000', 'narration', options)).toBe('Зонт стоит 1,000');
    expect(t('Зонт стоит 1，000', 'narration')).toBe('Зонт стоит 1,000');
  });

  test("stay without the original's language", () => {
    expect(applyTypography('«Да»。', 'dialogue', { target: 'ru' })).toEqual({
      text: '«Да»。',
      changes: [],
    });
  });
});

describe('the end mark of a phrase the original finished', () => {
  test('comes last, on the text without its outer quotes', () => {
    const options = { target: 'ru', source: '「傘を持ってきたよ」' };
    const { text, changes } = applyTypography('«Я принесла зонт»', 'dialogue', options);
    expect(text).toBe('Я принесла зонт.');
    expect(changes.map((c) => c.rule)).toEqual(['dialogue-brackets', 'end-mark']);
    expect(applyTypography(text, 'dialogue', options)).toEqual({ text, changes: [] });
  });

  test('the languages tell which quote closes a second half', () => {
    const half = { target: 'fr', sourceLanguage: 'ja', source: '…雨だから」' };
    expect(applyTypography('et je suis rentré »', 'dialogue', half).text).toBe(
      'et je suis rentré ».',
    );
    const french = { target: 'ru', source: 'et je suis rentré. »' };
    expect(applyTypography('и я вернулся', 'narration', french).text).toBe('и я вернулся');
    const known = { ...french, sourceLanguage: 'fr' };
    expect(applyTypography('и я вернулся', 'narration', known).text).toBe('и я вернулся.');
  });

  test('without the original there is none', () => {
    expect(applyTypography('«Я принесла зонт»', 'dialogue', { target: 'ru' }).text).toBe(
      'Я принесла зонт',
    );
  });

  test('is the one of the translation, and none where its writing has none', () => {
    const into = (target: string, text: string) =>
      applyTypography(text, 'narration', { target, source: 'She brought an umbrella.' }).text;
    expect(into('zh-Hans', '她带了伞')).toBe('她带了伞。');
    expect(into('zh-Hans', '她带了伞。')).toBe('她带了伞。');
    expect(into('th', 'เธอเอาร่มมา')).toBe('เธอเอาร่มมา');
  });

  test('a line that is one quotation takes none, whichever quotes its language writes', () => {
    const kept = { source: '「雨だった。」', dialogueBrackets: 'keep' } as const;
    for (const [target, text] of [
      ['ru', '«Шёл дождь»'],
      ['en', '“It was raining”'],
      ['de', '„Es hat geregnet“'],
      ['da', '»Det regnede«'],
      ['sv', '”Det regnade”'],
      ['fi', '”Satoi vettä”'],
      ['hu', '„Esett az eső”'],
      ['pl', '„Padał deszcz”'],
      ['ro', '„A plouat”'],
      ['hr', '„Padala je kiša”'],
    ] as const) {
      expect(applyTypography(text, 'narration', { ...kept, target }).text).toBe(text);
      expect(applyTypography(text, 'dialogue', { ...kept, target }).text).toBe(text);
    }
    const inner = { target: 'en', source: '『雨だった。』' };
    expect(applyTypography('『It was raining』', 'narration', inner).text).toBe('‘It was raining’');
  });

  test('a line the project keeps in quotes takes none, and settles in one pass with every policy', () => {
    for (const dialogueBrackets of ['remove', 'guillemets', 'keep'] as const) {
      for (const text of ['«Я принесла зонт»', 'Я принесла „зонт“', '(Я принесла зонт)', 'Зонт ']) {
        const options = { target: 'ru', source: '「傘だよ」', dialogueBrackets };
        const once = applyTypography(text, 'dialogue', options).text;
        expect(applyTypography(once, 'dialogue', options).text).toBe(once);
      }
    }
    expect(
      applyTypography('「Я принесла зонт」', 'dialogue', {
        target: 'ru',
        source: '「傘を持ってきたよ」',
        dialogueBrackets: 'guillemets',
      }).text,
    ).toBe('«Я принесла зонт»');
  });
});
