import { describe, expect, test } from 'vitest';
import { sourceMarksLeft, withoutSourceMarks } from '../../src/typography/source-marks.ts';

/** The text with the translation's own marks, checked to stay as it is on a second pass. */
function replaced(text: string, source: string, target: string): string {
  const once = withoutSourceMarks(text, { source, target });
  expect(withoutSourceMarks(once, { source, target })).toBe(once);
  return once;
}

describe('the full stop and the comma of Japanese in a translation into Russian', () => {
  test.each([
    ['after a word', 'Дождь кончился。', 'Дождь кончился.'],
    ['after an ellipsis', 'Дождь кончился...。', 'Дождь кончился...'],
    ['after a dash', 'Дождь кончился —。', 'Дождь кончился —'],
    ['after a call', 'Дождь!。', 'Дождь!'],
    ['after a quotation', '«Дождь»。', '«Дождь».'],
    ['after a sign of its own', 'Дождь ♪。', 'Дождь ♪'],
    ['after a tilde', 'Дождь~。', 'Дождь~'],
    // A sign that is read out as a word ends no sentence.
    ['after a per cent', 'Осталось 50%。', 'Осталось 50%.'],
    ['between two sentences', 'Осталось 50%。Потом стемнело。', 'Осталось 50%. Потом стемнело.'],
    ['after a degree', 'На улице 30°。Жарко。', 'На улице 30°. Жарко.'],
    ['after a price', 'Зонт стоит 5 €。', 'Зонт стоит 5 €.'],
    ['after a plus', 'Только для 18+。', 'Только для 18+.'],
    ['after any other sign', 'Поворот на 90∠。', 'Поворот на 90∠.'],
    ['alone', '。', '.'],
    ['after a space', 'Дождь кончился 。', 'Дождь кончился.'],
    ['before the next sentence', 'Дождь кончился。Стало тихо', 'Дождь кончился. Стало тихо'],
    ['twice', 'Дождь кончился。 。', 'Дождь кончился.'],
    ['between an ellipsis and a word', 'Дождь...。Потом', 'Дождь... Потом'],
    // Joined, the full stop and the ellipsis would read as one run of dots on the next pass.
    ['before an ellipsis', 'Дождь。...Тишина', 'Дождь. ...Тишина'],
    ['between two ellipses', 'Дождь...。...Тишина', 'Дождь... ...Тишина'],
    ['before an ellipsis of one character', 'Дождь。…Тишина', 'Дождь. …Тишина'],
    // What stands before a tag decides, and the tag stays where it is.
    ['after a tag', '<b>дождь</b>。', '<b>дождь</b>.'],
    ['after a line break', 'дождь[n]。', 'дождь[n].'],
    ['after an ellipsis and a tag', 'дождь...</b>。', 'дождь...</b>'],
    ['after a tag alone', '<b>。', '<b>.'],
    ['after a tag and a space', 'дождь</b> 。Потом', 'дождь</b>. Потом'],
    ['a comma', 'Да、дождь', 'Да, дождь'],
    ['a comma with a space', 'Да、 дождь', 'Да, дождь'],
  ])('%s', (_name, text, expected) => {
    expect(replaced(text, 'ja', 'ru')).toBe(expected);
  });

  test.each([
    'На вывеске 「あめ。」 и зонт',
    'На вывеске あめ。 И зонт',
    'На вывеске 雨、あめ и зонт',
    'そうだね</b>。',
    'Зонт・Дождь',
    'Дождь кончился.',
    '',
  ])('stays as it is: %j', (text) => {
    expect(replaced(text, 'ja', 'ru')).toBe(text);
  });
});

describe('other pairs of languages', () => {
  test.each([
    ['hi', 'ru', 'Дождь кончился।', 'Дождь кончился.'],
    // Kept Hindi: its last word ends in a vowel sign.
    ['hi', 'ru', 'На вывеске बारिश का।', 'На вывеске बारिश का।'],
    // Bengali ends a sentence with the same mark as Hindi.
    ['hi', 'bn', 'বৃষ্টি থামল।', 'বৃষ্টি থামল।'],
    ['bn', 'ru', 'Дождь кончился। Стало тихо।', 'Дождь кончился. Стало тихо.'],
    ['km', 'ru', 'Дождь кончился។', 'Дождь кончился.'],
    ['ja', 'pa', 'ਮੀਂਹ ਰੁਕ ਗਿਆ。', 'ਮੀਂਹ ਰੁਕ ਗਿਆ।'],
    ['ar', 'ru', 'Да، дождь', 'Да, дождь'],
    ['ja', 'da', 'Han sagde »ja«。', 'Han sagde »ja«.'],
    ['ur', 'en', 'The rain stopped۔', 'The rain stopped.'],
    ['hy', 'ru', 'Дождь кончился։', 'Дождь кончился.'],
    ['my', 'en', 'Yes၊ the rain stopped။', 'Yes, the rain stopped.'],
    // Chinese and Japanese put no space after a mark.
    ['zh-Hans', 'ja', 'はい，雨です。', 'はい、雨です。'],
    // Chinese writes both marks itself: 、 between the things of a list.
    ['ja', 'zh-Hans', '带了伞、帽子。', '带了伞、帽子。'],
    // Thai has no mark to put in place of the full stop.
    ['ja', 'th', 'ฝนหยุดแล้ว。', 'ฝนหยุดแล้ว。'],
    // The marks of Russian are ASCII, which every writing shares.
    ['ru', 'ja', '雨です. はい, そう', '雨です. はい, そう'],
    // A Japanese phrase kept by a translation from English: not the original's language.
    ['en', 'ru', 'На вывеске あめ。', 'На вывеске あめ。'],
  ])('%s to %s: %s', (source, target, text, expected) => {
    expect(replaced(text, source, target)).toBe(expected);
  });
});

test.each([
  ['ja', 'ru', 'Зонт・Дождь 「да', '・「'],
  ['ja', 'ru', 'На вывеске あめ。 И ещё あめ。', '。'],
  ['ja', 'ru', 'Да, «дождь» — и всё…', ''],
  ['ja', 'th', 'ฝนหยุดแล้ว。', '。'],
  ['ja', 'zh-Hans', '带了伞、帽子。', ''],
  ['ru', 'en', 'The «rain» stopped', '«»'],
  ['en', 'ru', 'На вывеске あめ。', ''],
])('marks of %s left in %s: %s', (source, target, text, marks) => {
  expect(sourceMarksLeft(text, { source, target })).toBe(marks);
});

// A rule that looked for the spaces before a mark with a regular expression did not finish on runs like these.
describe('a very long run', () => {
  const TIMES = 200_000;

  test.each([
    ['full stops', `Да${'。'.repeat(TIMES)}`, 'Да.'],
    ['commas and spaces', `Да${'、 '.repeat(TIMES)}`, `Да${','.repeat(TIMES)} `],
    ['spaces and tabs with no mark', `Да${' \t'.repeat(TIMES)}Да`, `Да${' \t'.repeat(TIMES)}Да`],
    ['spaces before a mark', `Да${' '.repeat(TIMES)}。`, 'Да.'],
    ['spaces before a mark that stays', `あめ${' '.repeat(TIMES)}。`, `あめ${' '.repeat(TIMES)}。`],
    ['tags before a mark', `${'<a>'.repeat(TIMES)}。`, `${'<a>'.repeat(TIMES)}.`],
    ['tags and marks', '<a>。'.repeat(TIMES / 2), `<a>.${'<a>'.repeat(TIMES / 2 - 1)}`],
  ])('of %s', (_name, text, expected) => {
    expect(replaced(text, 'ja', 'ru') === expected).toBe(true);
  });
});
