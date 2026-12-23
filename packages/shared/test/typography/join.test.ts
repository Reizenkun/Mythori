import { describe, expect, test } from 'vitest';
import type { TypographyOptions } from '../../src/types/typography/typography.ts';
import type { UtterancePart } from '../../src/types/utterance/utterance.ts';
import { applyTypography } from '../../src/typography/index.ts';
import { mendedJoin, withJoinSpace, withoutPairHalf } from '../../src/typography/join.ts';
import { OPEN_CLOSE } from '../../src/typography/quote-marks.ts';

const FIRST: UtterancePart = { isFirst: true, isLast: false };
const MIDDLE: UtterancePart = { isFirst: false, isLast: false };
const LAST: UtterancePart = { isFirst: false, isLast: true };
const beside = (part: UtterancePart): UtterancePart => ({ ...part, join: 'nothing' });

/** The text as the typography leaves it, checked to stay as it is on a second pass. */
function typeset(
  text: string,
  utterance: UtterancePart | undefined,
  options: Partial<TypographyOptions> & { kind?: string } = {},
): string {
  const { kind = 'dialogue', ...rest } = options;
  const all = { target: 'ru', ...rest, utterance };
  const once = applyTypography(text, kind, all).text;
  expect(applyTypography(once, kind, all).text).toBe(once);
  return once;
}

describe('the space between two parts', () => {
  test.each([
    ['a later part takes one', 'что дождь кончился', beside(LAST), ' что дождь кончился'],
    ['a middle part takes one', 'что дождь', beside(MIDDLE), ' что дождь'],
    ['a later part keeps its own', ' что дождь кончился', beside(LAST), ' что дождь кончился'],
    ['two become one', '  что дождь кончился', beside(LAST), ' что дождь кончился'],
    ['an earlier part loses the one at its end', 'Я думала, ', beside(FIRST), 'Я думала,'],
  ])('%s', (_name, text, part, expected) => {
    expect(withJoinSpace(text, part, 'ru')).toBe(expected);
    expect(typeset(text, part)).toBe(expected);
    // The layout the original has at its ends does not bring a second one.
    expect(typeset(text, part, { source: ' 雨が ' })).toBe(expected);
  });

  test.each(['zh-Hans', 'ja', 'th'])('none where %s writes none', (target) => {
    expect(typeset('雨停了', beside(LAST), { target })).toBe('雨停了');
  });

  test('none where the engine parts them itself, joins none, or nobody knows', () => {
    for (const join of ['separator', null, undefined] as const) {
      expect(typeset('dass es regnet', { ...LAST, join }, { target: 'de' })).toBe('dass es regnet');
      expect(withJoinSpace('Ich dachte, ', { ...FIRST, join }, 'de')).toBe('Ich dachte, ');
    }
  });

  test('a line of spaces alone and an empty one stay as they are', () => {
    expect(typeset('  ', beside(LAST))).toBe('  ');
    expect(typeset('', beside(LAST))).toBe('');
  });
});

describe('half of the pair of speech marks', () => {
  test.each([
    ['ru', '«Я думала,', 'Я думала,'],
    ['ru', '"Я думала,', 'Я думала,'],
    ['ru', '「Я думала,', 'Я думала,'],
    ['ru', '««Я думала,', 'Я думала,'],
    ['de', '„Ich dachte,', 'Ich dachte,'],
    ['en', '“I thought', 'I thought'],
    ['fr', '«\u00a0Je pensais', 'Je pensais'],
    ['da', '»Jeg troede,', 'Jeg troede,'],
    ['sv', '”Jag trodde', 'Jag trodde'],
    // Another pair stands whole in it.
    ['ru', '«Он сказал „да“ и', 'Он сказал „да“ и'],
    ['ru', '«Он сказал «да» и', 'Он сказал «да» и'],
  ])('comes off the start of a first part (%s): %s', (target, text, expected) => {
    expect(typeset(text, FIRST, { target })).toBe(expected);
  });

  test.each([
    ['ru', '«Да», — сказал он и', '«Да», — сказал он и'],
    ['sv', '”Ja”, sade han och', '”Ja”, sade han och'],
    ['fr', '« Oui », dit-il,', '« Oui », dit-il,'],
    ['ru', 'Он сказал: «Да', 'Он сказал: «Да'],
  ])(
    'stays in a first part that closes it, or does not start with it (%s): %s',
    (target, text, expected) => {
      expect(typeset(text, FIRST, { target })).toBe(expected);
    },
  );

  test.each([
    ['ru', 'что дождь кончился»', 'что дождь кончился'],
    ['ru', 'что дождь кончился».', 'что дождь кончился.'],
    ['ru', 'что дождь кончился»!', 'что дождь кончился!'],
    ['ru', 'что дождь кончился»…', 'что дождь кончился...'],
    ['ru', 'что дождь кончился»»', 'что дождь кончился'],
    // The mark inside is the end of the sentence already.
    ['ru', 'что дождь кончился.».', 'что дождь кончился.'],
    ['ru', 'разве дождь кончился?».', 'разве дождь кончился?'],
    ['ru', 'что дождь кончился»!»', 'что дождь кончился!'],
    ['ru', 'что дождь —"', 'что дождь —'],
    ['de', 'dass es regnet.“', 'dass es regnet.'],
    ['pl', 'że pada.”', 'że pada.'],
    ['fr', 'qu’il pleuvait. »', 'qu’il pleuvait.'],
    ['fr', 'qu’il pleut » ?', 'qu’il pleut ?'],
    ['da', 'det regnede.«', 'det regnede.'],
    ['sv', 'att det regnade.”', 'att det regnade.'],
    // The line holds another pair whole.
    ['ru', '«да», — сказал он».', '«да», — сказал он.'],
    ['sv', '”ja”, sade han.”', '”ja”, sade han.'],
    // Another pair is all the rest: a reply in one pair loses it.
    ['ru', '„да“»', 'да'],
    // Three straight quotes are paired once the reply's own is gone.
    ['ru', 'и он сказал "да""', 'и он сказал «да»'],
    ['ja', '雨だった」。', '雨だった。'],
  ])('comes off the end of a last part (%s): %s', (target, text, expected) => {
    expect(typeset(text, LAST, { target })).toBe(expected);
  });

  test.each([
    ['ru', 'а он сказал «да».'],
    ['ru', '...«Медная лодка»'],
    ['en', '...“Copper Boat”'],
    ['sv', 'och han sade ”ja”.'],
    ['en', 'and he said “no”'],
    ['en', 'on the sailors’'],
  ])('stays in a last part that opens it (%s): %s', (target, text) => {
    expect(typeset(text, LAST, { target })).toBe(text);
  });

  test('stays in a middle part, in a whole reply and in a line that is no part', () => {
    for (const text of ['«что дождь', 'что дождь»']) {
      expect(typeset(text, MIDDLE)).toBe(text);
      expect(typeset(text, { isFirst: true, isLast: true })).toBe(text);
      expect(typeset(text, undefined)).toBe(text);
    }
  });

  test('stays in another kind of line and where the project keeps or sets the marks', () => {
    expect(typeset('«Я думала,', FIRST, { kind: 'narration' })).toBe('«Я думала,');
    for (const dialogueBrackets of ['keep', 'guillemets'] as const)
      expect(typeset('«Я думала,', FIRST, { dialogueBrackets })).toBe('«Я думала,');
  });

  test('stays where the line is nothing else', () => {
    expect(typeset('«', FIRST)).toBe('«');
    expect(typeset('»', LAST)).toBe('»');
  });
});

describe('a cut reply as a whole', () => {
  const reply = (languages: [from: string, into: string], source: string[], text: string[]) =>
    source
      .map((line, at) => {
        const part = { isFirst: at === 0, isLast: at === source.length - 1, join: 'nothing' };
        const [sourceLanguage, target] = languages;
        const options = { target, source: line, sourceLanguage };
        return typeset(text[at] ?? '', part as UtterancePart, options);
      })
      .join('');

  test('reads as one phrase, with a full stop at its end and none in its middle', () => {
    expect(reply(['ja', 'ru'], ['「傘は', '持ったよ」'], ['«Зонт', 'я взяла»'])).toBe(
      'Зонт я взяла.',
    );
    expect(
      reply(
        ['ja', 'de'],
        ['「彼は『来る』', 'と', '言ったよ」'],
        ['„Er sagte ‚ja‘', 'und', 'ging“'],
      ),
    ).toBe('Er sagte ‚ja‘ und ging.');
    expect(
      reply(['ru', 'en'], ['«Я думала,', 'дождь кончился».'], ['“I thought', 'it stopped”']),
    ).toBe('I thought it stopped.');
    expect(reply(['en', 'zh-Hans'], ['“I thought', 'it stopped.”'], ['“我以为', '雨停了”'])).toBe(
      '我以为雨停了。',
    );
    // A closing mark after a space, and one that opens in most other languages.
    expect(
      reply(['fr', 'pl'], ['« Je pensais', 'qu’il pleuvait »'], ['„Myślałam', 'że pada”']),
    ).toBe('Myślałam że pada.');
    expect(
      reply(['da', 'en'], ['»Jeg troede', 'det regnede —«'], ['“I thought', 'it rained”']),
    ).toBe('I thought it rained.');
  });

  test('keeps the sentence its first part finishes', () => {
    expect(reply(['ja', 'ru'], ['「雨だった。', '傘は？」'], ['«Шёл дождь', 'А зонт?»'])).toBe(
      'Шёл дождь. А зонт?',
    );
  });
});

test('the two steps are named among the changes', () => {
  const { changes } = applyTypography('что дождь кончился»', 'dialogue', {
    target: 'ru',
    source: '雨は止んだよ」',
    utterance: beside(LAST),
  });
  expect(changes.map((c) => c.rule)).toEqual(['utterance-pair', 'utterance-join', 'end-mark']);
});

test('a stored text is told what the two steps would change in it', () => {
  expect(mendedJoin('что дождь кончился».', 'dialogue', beside(LAST), 'ru')).toEqual({
    text: ' что дождь кончился.',
    lostPairHalf: true,
    tookSpace: true,
  });
  expect(mendedJoin('that it stopped', 'dialogue', LAST, 'en')).toEqual({
    text: 'that it stopped',
    lostPairHalf: false,
    tookSpace: false,
  });
  expect(mendedJoin('»Jeg troede', 'dialogue', FIRST, 'da').lostPairHalf).toBe(true);
  expect(mendedJoin('«Я думала,', 'narration', FIRST, 'ru').lostPairHalf).toBe(false);
});

test('very long runs of marks and spaces are read in one pass', () => {
  const pieces = ['«', '»', '«»', '« ', '» ', '"', '„“', '「', '」', '.', '….', ' ', '».'];
  for (const run of pieces.map((piece) => piece.repeat(30_000))) {
    for (const part of [FIRST, LAST]) {
      const once = withoutPairHalf(`${run}Да${run}`, part, OPEN_CLOSE);
      expect(withoutPairHalf(once, part, OPEN_CLOSE) === once).toBe(true);
      const joined = withJoinSpace(run, beside(part), 'ru');
      expect(withJoinSpace(joined, beside(part), 'ru') === joined).toBe(true);
    }
  }
});
