import { expect, test } from 'vitest';
import { TRANSLATION_MAX_CHARACTERS } from '../../src/schemas/project/projects.ts';
import { requestMark } from '../../src/validate/request-mark.ts';

test.each([
  ['灯りをつけて', '12. [dialogue] Включи свет', '12. [dialogue]'],
  ['灯りをつけて', '12. [dialogue] (speaker: Мио) Включи свет', '12. [dialogue] (speaker: Мио)'],
  ['Light the lamp', '[dialogue] (speaker: 미오) 등을 켜', '[dialogue] (speaker: 미오)'],
  ['Light the lamp', '[dialogue] 등을 켜', '[dialogue]'],
  ['Включи свет', '[dialogue]把灯打开', '[dialogue]'],
  ['비가 온다', '  [narration]   It rains', '[narration]'],
  ['Go home', '\u3000[choice] 家に帰る', '[choice]'],
  ['ミオ', '[name] Mio', '[name]'],
  ['起動', '[system] Booting', '[system]'],
  ['Und dann', '[dialogue, goes on from 3] Et puis', '[dialogue, goes on from 3]'],
  ['灯りをつけて', '(speaker: Old Guard) Light the lamp', '(speaker: Old Guard)'],
  ['Включи свет', '7.(speaker: Mio) Light the lamp', '7.(speaker: Mio)'],
  ['Light the lamp', '7. (speaker: ミオ)灯りをつけて', '7. (speaker: ミオ)'],
  ['起動', '3.[system]Запуск', '3.[system]'],
])('finds the mark copied before a translation of %j: %j', (source, text, mark) => {
  expect(requestMark(source, text)).toBe(mark);
});

test.each([
  ['a number alone', '12. Включи свет'],
  ['a kind in the middle', 'Light [dialogue] the lamp'],
  ['a kind with a capital', '[Dialogue] Light the lamp'],
  ['a word that is no kind', '[dialog] 등을 켜'],
  ['a kind that does not close', '[dialogue'],
  ['a speaker without the colon', '(speaker Mio) 把灯打开'],
  ['a speaker with a capital', '(Speaker: Mio) Light the lamp'],
  ['a speaker that does not close', '(speaker: Mio Light the lamp'],
  ['the sign before a translation shown as context', '= Включи свет'],
  ['a heading of the request', '# Chunk to translate'],
  ['full-width signs', '１２．［dialogue］ 把灯打开'],
  ['no mark at all', 'Light the lamp'],
])('takes %s for no mark', (_, text) => {
  expect(requestMark('灯りをつけて', text)).toBeNull();
});

test.each([
  ['[system] 起動', '[system] Booting', null],
  ['  [system] Booting', '[system] 시동', null],
  ['(speaker: A) гудит', '(speaker: A) hums', null],
  ['[system] 起動', '3. [system] Запуск', '3. [system]'],
  ['[name] Mio', '[system] 澪', '[system]'],
])('leaves a game its own opening: %j, %j', (source, text, mark) => {
  expect(requestMark(source, text)).toBe(mark);
});

/** The longest text a line may have, of the unit over and over. */
function filled(unit: string): string {
  const times = Math.ceil(TRANSLATION_MAX_CHARACTERS / unit.length);
  return unit.repeat(times).slice(0, TRANSLATION_MAX_CHARACTERS);
}

test('reads the longest text of a line at once, whatever it repeats', () => {
  const texts = {
    spaces: `${filled(' ')}x`,
    'full-width spaces': `${filled('\u3000')}x`,
    digits: `${filled('1')}x`,
    numbers: `${filled('1.')}x`,
    'spaced numbers': `${filled('1. ')}x`,
    'a kind that does not close': `[dialogue,${filled('a')}`,
    'kinds that do not close': filled('[dialogue,'),
    'spaces between a kind and a speaker that does not close': `[dialogue]${filled(' ')}(speaker:${filled('a')}`,
    'a speaker that does not close': `(speaker:${filled('a')}`,
    'speakers that do not close': filled('(speaker:'),
    marks: filled('1. [dialogue] '),
  };
  for (const [name, text] of Object.entries(texts)) {
    const startedAt = performance.now();
    requestMark('x', text);
    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs, name).toBeLessThan(500);
  }
});
