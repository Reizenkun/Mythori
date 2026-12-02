import { expect, test } from 'vitest';
import { linesRead } from '../../tools/answer-lines.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

// glm-5.3 answered a 40-line chunk with JSON that could not be read about one
// time in nine (24 of 209 first answers, 2026-11-11), and the whole request was
// paid for again. Five such answers kept whole all broke the same way: the
// punctuation between two fields was lost, most often after a text that ends
// in a comma, and every line of the translation was still there. The shapes
// below are theirs.

const wrapped = (items: string) => `{"items":[${items}]}`;
const read = (raw: string) =>
  linesRead(raw)?.items.map((item) => [item.n, item.text, item.mergeWithNext ?? null]);

test('a text that ends in a comma, with the comma and the quote before the next field lost', () => {
  const raw = wrapped(
    '{"n":273,"text":"потому что..."},{"n":274,"text":"Вдруг внутри них спят крошечные существа,"mergeWithNext":true},{"n":275,"text":"знаешь?"}',
  );
  expect(() => JSON.parse(raw)).toThrow();
  expect(read(raw)).toEqual([
    [273, 'потому что...', null],
    [274, 'Вдруг внутри них спят крошечные существа,', true],
    [275, 'знаешь?', null],
  ]);
});

test('a field begun after the text and never written', () => {
  const raw = wrapped(
    '{"n":255,"text":"поведал секрет: «слепи, потом шлёпни,","},{"n":256,"text":"потом поставь клеймо — Б»."}',
  );
  expect(() => JSON.parse(raw)).toThrow();
  expect(read(raw)).toEqual([
    [255, 'поведал секрет: «слепи, потом шлёпни,', null],
    [256, 'потом поставь клеймо — Б».', null],
  ]);
});

test('a line whose number was lost is left out, not guessed; the lines around it are read', () => {
  const raw = wrapped(
    '{"n":32,"text":"М-м... Воздух уже наполнился ароматом."},{"n":text":"А, вот и вы."},{"n":34,"text":"Сегодня можно наесться вволю. Когда праздник","mergeWithNext":true}',
  );
  expect(read(raw)).toEqual([
    [32, 'М-м... Воздух уже наполнился ароматом.', null],
    [34, 'Сегодня можно наесться вволю. Когда праздник', true],
  ]);
});

test('a text with a quote the model did not escape is left out: where it ends cannot be told', () => {
  expect(
    read(wrapped('{"n":5,"text":"Он сказал "привет" и ушёл."},{"n":6,"text":"Ладно."}')),
  ).toEqual([[6, 'Ладно.', null]]);
});

test('answers of another shape than asked hold their lines too: a list without the object around it, an empty item among the lines', () => {
  expect(read('[{"n":1,"text":"Да."},{"n":2,"text":"Она сказала: \\"нет\\"."}]')).toEqual([
    [1, 'Да.', null],
    [2, 'Она сказала: "нет".', null],
  ]);
  expect(
    read(wrapped('{"n":1,"text":"Да."},{},{"n":3,"text":"Нет.","mergeWithNext":false}')),
  ).toEqual([
    [1, 'Да.', null],
    [3, 'Нет.', false],
  ]);
});

test('an answer with no line in it reads as nothing', () => {
  expect(linesRead('Here is the translation you asked for.')).toBeNull();
  expect(linesRead('')).toBeNull();
  expect(linesRead(undefined)).toBeNull();
});

// Three runs of optional space stood side by side after the text, and every
// split of a long run between them was tried: a line without its brace
// followed by 4,000 spaces took 8 seconds.
const line = '{"n":1,"text":"a"';
const spaces = ' '.repeat(4000);

test.each([
  ['a line without its brace, then spaces', line + spaces],
  ['the same, then a field name', `${line + spaces}mergeWithNext`],
  ['a comma, then spaces', `${line},${spaces}x`],
  ['a comma and a quote, then spaces', `${line},"${spaces}x`],
  ['the join field, then spaces', `${line} , mergeWithNext" : true${spaces}x`],
])('%s: read in time and holds no line', (_, raw) => {
  let lines: unknown;
  const took = elapsedMs(() => {
    lines = linesRead(raw);
  });
  expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
  expect(lines).toBeNull();
});

test.each([
  ['compact', '{"n":1,"text":"a"}', [[1, 'a', null]]],
  ['spaced', '{ "n" : 1 , "text" : "a" }', [[1, 'a', null]]],
  ['broken over lines', '{\r\n\t"n":1,\r\n\t"text":"a"\r\n}', [[1, 'a', null]]],
  ['a field begun', `${line},"}`, [[1, 'a', null]]],
  ['a field begun, spaced', `${line} , " }`, [[1, 'a', null]]],
  [
    'pretty-printed with the join',
    '{\n  "n": 1,\n  "text": "a",\n  "mergeWithNext": true\n}',
    [[1, 'a', true]],
  ],
  ['the join', `${line},"mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join, spaced', `${line} , "mergeWithNext" : true }`, [[1, 'a', true]]],
  ['the join without its comma', `${line}"mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join without its comma and quote', `${line}mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join without its quote', `${line},mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join after a space, without its quote', `${line} mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join after two spaces', `${line}  "mergeWithNext":true}`, [[1, 'a', true]]],
  ['the join, then a field begun', `${line},"mergeWithNext":true,"}`, [[1, 'a', true]]],
  ['the join, then a field begun, spaced', `${line},"mergeWithNext":true , " }`, [[1, 'a', true]]],
  ['the join as false', `${line},"mergeWithNext":false}`, [[1, 'a', false]]],
  ['escapes of a quote and a backslash', String.raw`{"n":1,"text":"a\"b\\"}`, [[1, 'a"b\\', null]]],
  ['an escaped line break', String.raw`{"n":1,"text":"a\nb"}`, [[1, 'a\nb', null]]],
  ['an empty text', '{"n":1,"text":""}', [[1, '', null]]],
  [
    'two lines side by side',
    '{"n":1,"text":"a"}{"n":2,"text":"b"}',
    [
      [1, 'a', null],
      [2, 'b', null],
    ],
  ],
  ['a line without its brace before the next', `${line}   {"n":2,"text":"b"}`, [[2, 'b', null]]],
])('%s is read as before', (_, raw, expected) => {
  expect(read(raw)).toEqual(expected);
});

test.each([
  ['a comma before the brace', `${line},}`],
  ['a quote before the brace', `${line}"}`],
  ['two commas', `${line},,"mergeWithNext":true}`],
  ['a comma after the join', `${line},"mergeWithNext":true,}`],
  ['the join as a string', `${line},"mergeWithNext":"true"}`],
  ['the join in capitals', `${line},"mergeWithNext":True}`],
  ['another field after the join', `${line},"mergeWithNext":true,"other":1}`],
  ['another field', `${line},"other":1}`],
  ['the join without both its quotes', `${line}mergeWithNext:true}`],
  ['the text first', '{"text":"a","n":1}'],
  ['the number as a string', '{"n":"1","text":"a"}'],
  ['the join before the text', '{"n":1,"mergeWithNext":true,"text":"a"}'],
  ['no brace', line],
  ['no brace, then spaces', `${line}   `],
  ['a raw line break in the text', '{"n":1,"text":"a\nb"}'],
  ['the number 0', '{"n":0,"text":"a"}'],
])('%s is not read, as before', (_, raw) => {
  expect(read(raw)).toBeUndefined();
});

// A quote the model did not escape, right before a brace inside the text, made
// that brace the item's end, and the text was read short ("Use " of `Use "} here.`).
// An item ends only where what follows can follow an item.
const next = '{"n":2,"text":"OK"}';

test.each([
  ['a brace', `{"n":1,"text":"Use "} here."},${next}`],
  ['a field begun and a brace', `{"n":1,"text":"Use ","} here."},${next}`],
  ['the join and a brace', `{"n":1,"text":"Use "mergeWithNext":true} here."},${next}`],
  ['a brace and a full stop', `{"n":1,"text":"Use "}."},${next}`],
  ['a brace and a quote', `{"n":1,"text":"Use "}"},${next}`],
  // A text often holds a tilde or two: they make no fence.
  ['a brace and a tilde', `{"n":1,"text":"Use "}~ here."},${next}`],
  ['a brace, a space and a tilde', `{"n":1,"text":"Use "} ~ here."},${next}`],
  ['a brace and two tildes', `{"n":1,"text":"Use "}~~ here."},${next}`],
])(
  'a quote before %s inside the text is no end of the line: it is left out, the next is read',
  (_, raw) => {
    expect(read(raw)).toEqual([[2, 'OK', null]]);
  },
);

const first = [1, 'a', null];
const both = [first, [2, 'OK', null]];

test.each([
  ['the end', '', [first]],
  ['a line break', '\n', [first]],
  ['a comma, spaced, and the next', ` , ${next}`, both],
  ['the next', next, both],
  ['a line break and the next', `\n${next}`, both],
  ['a comma and a bracket', ',]', [first]],
  ['a space and a bracket', ' ]', [first]],
  ['a brace', '}', [first]],
  ['a bracket and a brace', ']}', [first]],
  ['a line break and a fence', '\n```', [first]],
])('an item followed by %s is read as before', (_, after, expected) => {
  expect(read(`{"n":1,"text":"a"}${after}`)).toEqual(expected);
});

// Three tildes make a code fence as three backticks do. The line right before
// a closing fence of tildes was left out, and an answer that held only that
// line read as nothing.
test.each([
  ['the last of two lines', `~~~json\n{"n":1,"text":"a"}\n${next}\n~~~`, both],
  ['the only line of the answer', '~~~json\n{"n":1,"text":"a"}\n~~~', [first]],
])('%s, before a closing fence of tildes, is read', (_, raw, expected) => {
  expect(read(raw)).toEqual(expected);
});

test.each([
  ['a semicolon', ';'],
  ['a quote', '"'],
  ['a letter', 'x'],
  ['a full stop', '.'],
])('an item followed by %s is left out', (_, after) => {
  expect(read(`{"n":1,"text":"a"}${after}`)).toBeUndefined();
});

// Limit: where a sign that may follow an item stands after the brace, the
// brace cannot be told from the item's end, and the text is still read short.
test.each([
  ['a comma', ','],
  ['a bracket', ']'],
  ['a brace', '{'],
  ['a closing brace', '}'],
  ['a fence', '```'],
  ['a fence of tildes', '~~~'],
])('a quote before a brace and %s inside the text is still read short', (_, sign) => {
  expect(read(`{"n":1,"text":"Use "}${sign} here."}`)).toEqual([[1, 'Use ', null]]);
});
