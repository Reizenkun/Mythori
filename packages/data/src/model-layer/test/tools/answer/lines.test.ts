import { expect, test } from 'vitest';
import { linesRead } from '../../../tools/answer/lines.ts';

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
