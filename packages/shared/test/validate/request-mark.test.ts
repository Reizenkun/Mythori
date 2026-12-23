import { describe, expect, test } from 'vitest';
import {
  KEY_MAX_CHARACTERS,
  TRANSLATION_MAX_CHARACTERS,
} from '../../src/schemas/project/projects.ts';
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
  ['Далее\n2. [dialogue] (speaker: Mio) Привет', '2. [dialogue] (speaker: Mio)'],
  ['Да.\r\n[system] Запуск', '[system]'],
  ['Go on\u0085[dialogue] Stay', '[dialogue]'],
  ['Go on\u2028[choice] Stay', '[choice]'],
  ['Go on\u2029(speaker: Mio) Stay', '(speaker: Mio)'],
  ['[dialogue]\n(speaker: Mio) 등을 켜', '[dialogue]'],
])('finds the mark copied into a later line of the text: %j', (text, mark) => {
  expect(requestMark('灯りをつけて', text)).toBe(mark);
});

test.each([
  ['«[dialogue] Привет»', '«[dialogue]'],
  ['"(speaker: Mio) Hi"', '"(speaker: Mio)'],
  ['**2. [dialogue]** Привет', '**2. [dialogue]'],
  ['2) [dialogue] Привет', '2) [dialogue]'],
  ['- [narration] It rains', '- [narration]'],
  ['> [dialogue] Привет', '> [dialogue]'],
  ['１２． [dialogue] 把灯打开', '１２． [dialogue]'],
])('finds the mark behind signs of any kind: %j', (text, mark) => {
  expect(requestMark('灯りをつけて', text)).toBe(mark);
});

// A name is written into the label as it is: the label is read up to its first closing bracket.
test.each([
  ['(speaker: Mio (young)) Hello', '(speaker: Mio (young)'],
  ['3. [dialogue] (speaker: Mio (young)) Hello', '3. [dialogue] (speaker: Mio (young)'],
])('finds the mark of a speaker whose name holds brackets: %j', (text, mark) => {
  expect(requestMark('灯りをつけて', text)).toBe(mark);
});

/** The label of a speaker, with so many characters between its colon and its closing bracket. */
const labelOf = (characters: number) => `(speaker:${' '.padEnd(characters, 'a')})`;

test('finds the mark of a speaker with the longest name, and reads no longer one', () => {
  const longest = labelOf(1 + KEY_MAX_CHARACTERS);
  expect(requestMark('灯りをつけて', `${longest} Hello`)).toBe(longest);
  expect(requestMark('灯りをつけて', `${labelOf(2 + KEY_MAX_CHARACTERS)} Hello`)).toBeNull();
});

test.each([
  ['a number alone', '12. Включи свет'],
  ['a kind after a word', 'Light [dialogue] the lamp'],
  ['a kind after words', 'Он сказал: [system] включена'],
  ['a kind with a capital', '[Dialogue] Light the lamp'],
  ['a word that is no kind', '[dialog] 등을 켜'],
  ['a kind that does not close', '[dialogue'],
  ['a kind that closes in the next line', '[dialogue,\ngoes on] 등을 켜'],
  ['a speaker without the colon', '(speaker Mio) 把灯打开'],
  ['a speaker with a capital', '(Speaker: Mio) Light the lamp'],
  ['a speaker that does not close', '(speaker: Mio Light the lamp'],
  ['a speaker that closes in the next line', '(speaker: Mio\n) Light the lamp'],
  ['the sign before a translation shown as context', '= Включи свет'],
  ['a heading of the request', '# Chunk to translate'],
  ['full-width signs', '１２．［dialogue］ 把灯打开'],
  ['no mark at all', 'Light the lamp'],
  ['an empty text', ''],
])('takes %s for no mark', (_, text) => {
  expect(requestMark('灯りをつけて', text)).toBeNull();
});

describe('a kind or a label of the original', () => {
  test.each([
    ['[system] 起動', '[system] Booting'],
    ['  [system] Booting', '[system] 시동'],
    ['(speaker: A) гудит', '(speaker: A) hums'],
    ['ようこそ、[name]さん', '[name], welcome!'],
    ['Hello, [name]!', '[name], привет!'],
    ['名前\n[name]', 'Имя\n[name]'],
    ['おい[name]、[name]！', '[name] и [name]'],
    ['これは(speaker: Mio (young))', '(speaker: Mio (young)) это'],
    // One piece of the original holds the other.
    ['これは(speaker: [name])', '[name] это'],
    ['これは[dialogue, (speaker: A)]', '(speaker: A) это'],
  ])('is the game’s own wherever it stands: %j, %j', (source, text) => {
    expect(requestMark(source, text)).toBeNull();
  });

  test.each([
    ['[name] Mio', '[system] 澪', '[system]'],
    ['ようこそ、[name]さん', '[dialogue] Привет, [name]', '[dialogue]'],
    ['ようこそ、[name]さん', '[name] (speaker: Mio) Привет', '[name] (speaker: Mio)'],
    ['ようこそ、[name]さん', '[name,1] Привет', '[name,1]'],
    [
      'これは[dialogue]',
      '[dialogue] (speaker: Mio (young)) это',
      '[dialogue] (speaker: Mio (young)',
    ],
    // The game's own at the start of one line, the copied one at the start of the next.
    ['ようこそ、[name]さん', '[name]\n[dialogue] Привет', '[dialogue]'],
    ['ようこそ、[name]さん', '[name]\r\n[dialogue] Привет', '[dialogue]'],
    ['ようこそ、[name]さん', '[name] \n\n [dialogue] Привет', '[dialogue]'],
    ['ようこそ、[name]さん', '[name]\u2029(speaker: Mio) Привет', '(speaker: Mio)'],
    ['これは(speaker: A)', '(speaker: A)\n(speaker: B) это', '(speaker: B)'],
  ])('does not cover another one: %j, %j', (source, text, mark) => {
    expect(requestMark(source, text)).toBe(mark);
  });

  // Not to be told from the game's own text: named here, so that a change of it is seen.
  test.each([
    ['its number', '[system] 起動', '3. [system] Booting'],
    ['a mark right after it', 'ようこそ、[name]さん', '[name] [dialogue] Привет'],
  ])('covers what is copied with it: %s', (_, source, text) => {
    expect(requestMark(source, text)).toBeNull();
  });
});

test('one call moves nothing in the next', () => {
  const answers = [
    ['x', '[dialogue] a\n[dialogue] b'],
    ['x', '[dialogue] a\n[dialogue] b'],
    ['x', '[dialogue] a'],
    ['x[name]', '[name] a'],
    ['x', '[name] a'],
  ].map(([source = '', text = '']) => requestMark(source, text));
  expect(answers).toEqual(['[dialogue]', '[dialogue]', '[dialogue]', null, '[name]']);
});

/** How long the longest text may take, on a machine at work with other things too. */
const LONGEST_TEXT_LIMIT_MS = 500;

/** The longest text a line may have, of the unit over and over. */
function filled(unit: string): string {
  const times = Math.ceil(TRANSLATION_MAX_CHARACTERS / unit.length);
  return unit.repeat(times).slice(0, TRANSLATION_MAX_CHARACTERS);
}

test('reads the longest text of a line at once, whatever it repeats', () => {
  const labels = Array.from({ length: 6000 }, (_, index) => `\n(speaker: ${index})`).join('');
  const texts: [string, { text: string; source?: string; mark: string | null }][] = [
    ['spaces', { text: `${filled(' ')}x`, mark: null }],
    ['full-width spaces', { text: `${filled('\u3000')}x`, mark: null }],
    ['line breaks', { text: `${filled('\n')}x`, mark: null }],
    ['digits', { text: `${filled('1')}x`, mark: null }],
    ['numbers', { text: `${filled('1.')}x`, mark: null }],
    ['spaced numbers', { text: `${filled('1. ')}x`, mark: null }],
    ['a kind that does not close', { text: `[dialogue,${filled('a')}`, mark: null }],
    ['kinds that do not close', { text: filled('[dialogue,'), mark: null }],
    [
      'spaces between a kind and a speaker that does not close',
      { text: `[dialogue]${filled(' ')}(speaker:${filled('a')}`, mark: '[dialogue]' },
    ],
    ['a speaker that does not close', { text: `(speaker:${filled('a')}`, mark: null }],
    ['speakers that do not close', { text: filled('(speaker:'), mark: null }],
    ['speakers that open a bracket', { text: filled('(speaker:('), mark: null }],
    ['a speaker of brackets that open', { text: `(speaker:${filled('(')}`, mark: null }],
    ['speakers with long names', { text: filled(`(speaker:${'a'.repeat(500)}`), mark: null }],
    [
      'an original of speakers that do not close',
      { text: '[dialogue]', source: filled(`(speaker:${'a'.repeat(500)}`), mark: '[dialogue]' },
    ],
    [
      'labels the original holds at its end',
      { text: labels, source: `${filled('(speaker:')}${labels}`, mark: null },
    ],
    ['marks', { text: filled('1. [dialogue] '), mark: '1. [dialogue]' }],
    ['marks in lines', { text: filled('\n1. [dialogue] '), mark: '1. [dialogue]' }],
  ];
  for (const [name, { text, source = 'x', mark }] of texts) {
    const startedAt = performance.now();
    const found = requestMark(source, text);
    const elapsedMs = performance.now() - startedAt;
    expect(found, name).toBe(mark);
    expect(elapsedMs, name).toBeLessThan(LONGEST_TEXT_LIMIT_MS);
  }
});
