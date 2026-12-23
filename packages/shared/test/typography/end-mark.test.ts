import { describe, expect, test } from 'vitest';
import { endsPhrase, withEndMark } from '../../src/typography/end-mark.ts';

/** The text with its end mark, a full stop unless another is named, checked to stay as it is on a second pass. */
function marked(
  text: string,
  source: string,
  kind = 'dialogue',
  own: Partial<Parameters<typeof withEndMark>[3]> = {},
): string {
  const mark = { fullStop: '.', ...own };
  const once = withEndMark(text, source, kind, mark);
  expect(withEndMark(once, source, kind, mark)).toBe(once);
  return once;
}

describe('an original that finishes its phrase', () => {
  test.each([
    // The full stop of each script.
    ['It was raining.', 'system'],
    ['雨だった。', 'narration'],
    ['बारिश हो रही थी।', 'narration'],
    ['Անձրև էր գալիս։', 'narration'],
    ['بارش ہو رہی تھی۔', 'narration'],
    ['မိုးရွာနေတယ်။', 'narration'],
    ['كان المطر يهطل.', 'narration'],
    // A full stop with something after it.
    ['"It was raining."', 'system'],
    ["'It was raining.'", 'system'],
    ['“It was raining.”', 'system'],
    ['„Es hat geregnet.“', 'system'],
    ['「雨だった。」', 'narration'],
    ['（雨だった。）', 'narration'],
    ['It was raining.<br>', 'system'],
    ['雨だった。[n]', 'narration'],
    ['雨だった。{br}', 'narration'],
    ['It was raining.  ', 'system'],
    ['「雨だった。{br}」', 'narration'],
    ['「雨だった。」[n]', 'narration'],
    ['「雨だった。」 <b></b> ', 'narration'],
    // A reply closed by its quote or bracket needs no mark of its own.
    ['「雨だね」', 'dialogue'],
    ['（雨だね）', 'dialogue'],
    ['「ひさしぶり～」', 'dialogue'],
    ['「{傘/かさ}」', 'dialogue'],
    ['「でも…」', 'dialogue'],
    ['「でも‥」', 'dialogue'],
    ['"But..."', 'dialogue'],
    // The second half of a reply cut in two.
    ['…雨だから」', 'dialogue'],
    ['雨だから」', 'dialogue'],
    ['下雨了”', 'dialogue'],
    ['og det regnede.«', 'narration'],
    ['because of the rain"', 'dialogue'],
    // A quote that opens a quotation in one language closes it in another.
    ['»Det regnede.«', 'narration'],
    ['»Es hat geregnet.«', 'narration'],
    ['‚Es hat geregnet.‘', 'narration'],
    ['”Det regnade.”', 'narration'],
    ['«\u00a0Il pleuvait.\u00a0»', 'narration'],
    ['« Il pleuvait. »', 'narration'],
    ['»Det regner«', 'dialogue'],
    ['„Es regnet“', 'dialogue'],
    ['»<i>Det regner</i>«', 'dialogue'],
    ['"But—"', 'dialogue'],
    ['他说：“下雨了”', 'dialogue'],
    ['他说："下雨了"', 'dialogue'],
    // Right after a mark that ends a sentence a quote closes, unless text follows it.
    ['因为下雨。"', 'narration'],
    ['因为下雨。“', 'narration'],
    ['weil es regnet…“', 'dialogue'],
    ['fordi det regner…«', 'dialogue'],
    ['他走了。"下雨了"', 'dialogue'],
    // A quotation in single quotes, and a word shortened inside one.
    ['‘It was raining’', 'dialogue'],
    ["'It was raining'", 'dialogue'],
    ['"I was just waitin\'"', 'dialogue'],
    ['‘Just waitin’.’', 'narration'],
    ['下雨了’', 'dialogue'],
  ])('%s (%s)', (source, kind) => {
    expect(endsPhrase(source, kind)).toBe(true);
    expect(marked('Шёл дождь', source, kind)).toBe('Шёл дождь.');
  });
});

describe('an original that does not', () => {
  test.each([
    // It asks or calls: a full stop would be the wrong mark.
    ['Is it raining?', 'dialogue'],
    ['「雨なの？」', 'dialogue'],
    ['Rain!', 'dialogue'],
    ['「雨だ！」', 'dialogue'],
    ['Rain?!', 'dialogue'],
    ['هل تمطر؟', 'dialogue'],
    // It trails off.
    ['And then...', 'dialogue'],
    ['And then…', 'dialogue'],
    ['And then...', 'narration'],
    ['「でも…」', 'narration'],
    ['"But..."', 'system'],
    // The dot of an abbreviation.
    ['Old Harbour L.T.', 'system'],
    ['The lamp I borrowed from Mr.', 'narration'],
    // A word alone, in each kind.
    ['Rain', 'dialogue'],
    ['Rain', 'narration'],
    ['Rain', 'choice'],
    ['Rain', 'system'],
    // A closing quote or bracket outside a reply: a label, a title.
    ['「雨だね」', 'narration'],
    ['「雨だね」', 'choice'],
    ['「雨だね」', 'system'],
    ['Umbrella (Hold)', 'system'],
    // The first half of a reply cut in two.
    ['「…雨だから、', 'dialogue'],
    ['「雨だから', 'dialogue'],
    // A first half that stops on the quote it opens, in the way of each language.
    ['He said, “', 'dialogue'],
    ['He said, "', 'dialogue'],
    ["He said, '", 'dialogue'],
    ['He left. “', 'narration'],
    ['Он ушёл. «', 'narration'],
    ['Er sagte: „', 'dialogue'],
    ['Han sagde: »', 'dialogue'],
    ['»Ja«, sagde han, »', 'dialogue'],
    ['”Ja”, sade han, ”', 'dialogue'],
    ['"Yes," he said, "', 'dialogue'],
    ['他说：“', 'dialogue'],
    ['他说“', 'dialogue'],
    ['他说“好”，又说“', 'dialogue'],
    // An apostrophe at the end of a word closes nothing.
    ["I was just waitin'", 'dialogue'],
    ['I was just waitin’', 'dialogue'],
    ['Aspetta un po’', 'dialogue'],
    ['‘Yes,’ he said, just waitin’', 'dialogue'],
    // Nothing but signs, or nothing.
    ['」', 'dialogue'],
    ['[n]', 'dialogue'],
    ['', 'dialogue'],
    ['  ', 'dialogue'],
    // Thai ends a sentence with no mark: nothing tells that this one is finished.
    ['ฝนกำลังตก', 'narration'],
  ])('%s (%s)', (source, kind) => {
    expect(endsPhrase(source, kind)).toBe(false);
    expect(marked('Шёл дождь', source, kind)).toBe('Шёл дождь');
  });
});

describe('a part of a reply the game cuts into several lines', () => {
  const EARLIER = { isFirst: true, isLast: false };
  const LAST = { isFirst: false, isLast: true };

  test.each([
    // A mark that closes inside the reply finishes nothing while the reply goes on.
    ['「彼は『来る』', 'dialogue', EARLIER, false],
    ['「雨（小雨）', 'dialogue', EARLIER, false],
    ['“He said ‘no’', 'dialogue', EARLIER, false],
    // A sentence of its own is finished, whatever follows it.
    ['「雨だった。', 'dialogue', EARLIER, true],
    ['「『雨だった。』', 'dialogue', EARLIER, true],
    ['“It was raining.', 'dialogue', { isFirst: false, isLast: false }, true],
    // At the end of the reply a quote closes, whatever stands before it.
    ['et il pleuvait. »', 'narration', LAST, true],
    ['et il pleuvait »', 'dialogue', LAST, true],
    ['but then—"', 'dialogue', LAST, true],
    ['雨だから」', 'dialogue', LAST, true],
    ['will it rain? »', 'dialogue', LAST, false],
    ['et il pleuvait »', 'narration', LAST, false],
  ])('%s (%s, %o)', (source, kind, part, isFinished) => {
    expect(endsPhrase(source, kind, undefined, part)).toBe(isFinished);
    const text = withEndMark('Шёл дождь', source, kind, { fullStop: '.', utterance: part });
    expect(text).toBe(isFinished ? 'Шёл дождь.' : 'Шёл дождь');
  });
});

describe('the language of the original tells what its quotes do', () => {
  test.each([
    // A mark that only closes there closes, whatever stands before it.
    ['fr', 'et je suis rentré. »', 'narration', true],
    ['fr', 'et je suis rentré »', 'dialogue', true],
    ['de', 'weil es regnet…“', 'dialogue', true],
    ['de', 'weil es regnet…‘', 'dialogue', true],
    ['cs', 'protože prší…“', 'dialogue', true],
    ['ru', 'потому что идёт дождь…“', 'dialogue', true],
    ['da', 'fordi det regner…«', 'dialogue', true],
    ['zh-Hans', '因为下雨”', 'dialogue', true],
    // One that only opens there opens.
    ['da', 'Han gik. »', 'narration', false],
    ['da', 'Han gik.»', 'narration', false],
    ['en', 'He left.“', 'narration', false],
    ['ru', 'Он ушёл.«', 'narration', false],
    // A pair of another language, and the language's own marks the other way round.
    ['en', 'The sign says „ja“', 'dialogue', true],
    ['pl', 'Powiedział »tak«', 'dialogue', true],
    // The place tells of a mark the language writes both ways, and of one it does not write.
    ['sv', 'eftersom det regnar”', 'dialogue', true],
    ['sv', 'Han gick. ”', 'narration', false],
    ['zh-Hans', '因为下雨。"', 'narration', true],
    ['de', '»Es hat geregnet.«', 'narration', true],
    ['de', 'Er ging. »', 'narration', false],
    // An apostrophe stays the word's own.
    ['en', 'I was just waitin’', 'dialogue', false],
    ['en', '‘It was raining’', 'dialogue', true],
  ])('%s: %s (%s)', (language, source, kind, isFinished) => {
    expect(endsPhrase(source, kind, language)).toBe(isFinished);
    const once = marked('Шёл дождь', source, kind, { sourceLanguage: language, target: 'ru' });
    expect(once).toBe(isFinished ? 'Шёл дождь.' : 'Шёл дождь');
  });
});

test.each([
  ['fr', 'et je suis rentré »', 'et je suis rentré ».'],
  ['fr', 'et je suis rentré\u00a0»', 'et je suis rentré\u00a0».'],
  ['fr', 'Il a dit «', 'Il a dit «'],
  ['da', 'fordi det regner «', 'fordi det regner «.'],
  ['da', 'Han sagde »', 'Han sagde »'],
  ['ru', 'и пошёл дождь»', 'и пошёл дождь».'],
])('the language of the translation tells it too: %s, %s', (target, text, expected) => {
  expect(marked(text, '…雨だから」', 'dialogue', { sourceLanguage: 'ja', target })).toBe(expected);
});

describe('the end of the translation', () => {
  const SOURCE = '「雨だね」';

  test.each([
    ['a word', 'Шёл дождь', 'Шёл дождь.'],
    ['a digit', 'Осталось 5', 'Осталось 5.'],
    ['a per cent', 'Осталось 50%', 'Осталось 50%.'],
    ['a degree', 'На улице 30°', 'На улице 30°.'],
    ['a price', 'Зонт стоит 5 €', 'Зонт стоит 5 €.'],
    ['an age', 'Только для 18+', 'Только для 18+.'],
    ['a letter outside the basic plane', 'Это 𝐀', 'Это 𝐀.'],
    ['a word that ends in a vowel sign', 'बारिश का', 'बारिश का.'],
    ['a letter with its accent apart', 'Трамваи\u0306', 'Трамваи\u0306.'],
    ['a stage direction in brackets', 'Дождь (смеётся)', 'Дождь (смеётся).'],
    ['two brackets', '(Дождь) и (снег)', '(Дождь) и (снег).'],
    ['a bracket inside a bracket', '(Дождь (сильный))', '(Дождь (сильный)).'],
    ['a quotation', 'Он сказал „да“', 'Он сказал „да“.'],
    ['a quotation in outer quotes', 'Он сказал «да»', 'Он сказал «да».'],
    ['two quotations', '«Дождь» и «снег»', '«Дождь» и «снег».'],
    ['two quotations in the same mark', '”Ja” och ”nej”', '”Ja” och ”nej”.'],
    ['two Danish quotations', '»Ja« og »nej«', '»Ja« og »nej«.'],
    ['a Danish quotation', 'Han sagde »ja«', 'Han sagde »ja«.'],
    ['a German inner quotation', 'Er sagte ‚ja‘', 'Er sagte ‚ja‘.'],
    ['a quotation in another writing', 'На вывеске „雨“', 'На вывеске „雨“.'],
    ['a quotation with spaces inside', 'Il a dit « oui »', 'Il a dit « oui ».'],
    ['a shortened word', "I was just waitin'", "I was just waitin'."],
    ['a shortened word with a curly mark', 'Aspetta un po’', 'Aspetta un po’.'],
    ['a shortened word in quotes', 'Ha detto “un po’”', 'Ha detto “un po’”.'],
    ['a thought in brackets', '(Шёл дождь)', '(Шёл дождь.)'],
    ['a thought in full-width brackets', '（Шёл дождь）', '（Шёл дождь.）'],
    ['a space before the word', ' шёл дождь', ' шёл дождь.'],
    ['spaces after the word', 'Шёл дождь  ', 'Шёл дождь.  '],
    ['spaces after a bracket', ' (Шёл дождь) ', ' (Шёл дождь.) '],
  ])('%s takes the mark', (_name, text, expected) => {
    expect(marked(text, SOURCE)).toBe(expected);
  });

  test.each([
    'Шёл дождь.',
    'Шёл дождь!',
    'Шёл дождь?',
    'Шёл дождь...',
    'Шёл дождь…',
    'Шёл дождь~',
    'Шёл дождь —',
    'Шёл дождь,',
    'Шёл дождь:',
    'Шёл дождь ♪',
    'Шёл дождь ♥\ufe0f',
    '(Шёл дождь.)',
    'Шёл дождь[n]',
    'Шёл дождь<br> ',
    'Шёл <b>дождь</b>',
    '{дождь/чтение}',
    '«Шёл дождь»',
    '„Шёл дождь“',
    '「Шёл дождь」',
    '"Шёл дождь"',
    "'Шёл дождь'",
    '”Det regnade”',
    '’Det regnade’',
    '„Esett az eső”',
    '»Det regnede«',
    '›Det regnede‹',
    '‚Es hat geregnet‘',
    '‘It was raining’',
    '‘It’s raining’',
    '« Il pleuvait »',
    // It stops on the quote it opens.
    'Он сказал «',
    'Er sagte„',
    'He said “',
    'Han sagde »',
    '',
    '   ',
  ])('stays as it is: %j', (text) => {
    expect(marked(text, SOURCE)).toBe(text);
  });
});

test("the mark is the one of the translation's language, and none where its writing has none", () => {
  const into = (text: string, fullStop: string) =>
    marked(text, 'It was raining.', 'narration', { fullStop });
  expect(into('下雨了', '。')).toBe('下雨了。');
  expect(into('बारिश हो रही थी', '।')).toBe('बारिश हो रही थी।');
  expect(into('Անձրև էր գալիս', '։')).toBe('Անձրև էր գալիս։');
  expect(into('ฝนกำลังตก', '')).toBe('ฝนกำลังตก');
});

// A rule that read the end of the line with a regular expression did not finish on runs like these.
describe('a very long run at the end of a line', () => {
  const TIMES = 200_000;
  const WORD = 'Да ';

  test.each([
    // The run, whether an original that ends in it finishes its phrase, and what a translation that ends in it gets.
    [' ', false, (run: string) => `Да.${run.slice(2)}`],
    [')', true, (run: string) => `${run}.`],
    [') ', true, (run: string) => `${run.trimEnd()}. `],
    [']', true, (run: string) => `${run}.`],
    ['<a', false, (run: string) => `${run}.`],
    ['<a>', false, (run: string) => run],
    ['[', false, (run: string) => run],
    ['[n]', false, (run: string) => run],
    ['.', false, (run: string) => run],
    ['a.', false, (run: string) => run],
    ['«', false, (run: string) => run],
    ['"', true, (run: string) => run],
    ['»', false, (run: string) => run],
    ['» ', false, (run: string) => run],
    ['” ', true, (run: string) => run],
    ['")', true, (run: string) => run],
    ['a"', true, (run: string) => `${run}.`],
    ["a'", false, (run: string) => `${run}.`],
    ['a’ ', false, (run: string) => `${run.trimEnd()}. `],
    ['。"', true, (run: string) => run],
    ['</a>»', true, (run: string) => run],
  ])('%j', (piece, isFinished, expected) => {
    const run = WORD + piece.repeat(TIMES);
    expect(endsPhrase(run, 'dialogue')).toBe(isFinished);
    expect(marked(run, '「雨だね」') === expected(run)).toBe(true);
    // The same run inside the line.
    expect(endsPhrase(`${run}Да`, 'dialogue')).toBe(false);
    expect(marked(`${run}Да`, '「雨だね」') === `${run}Да.`).toBe(true);
  });
});
