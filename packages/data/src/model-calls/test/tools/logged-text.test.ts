import { expect, test } from 'vitest';
import { CUT_MARK, loggedText } from '../../tools/logged-text.ts';

const LIMIT = 20;
/** How many characters of a cut text are its own. */
const KEPT = LIMIT - CUT_MARK.length;
/** One character of two halves, a surrogate pair. */
const PAIR = '\u{1f600}';

test('a text under the limit stays as it is', () => {
  const text = 'x'.repeat(LIMIT - 1);
  expect(loggedText(text, LIMIT)).toBe(text);
});

test('a text exactly at the limit stays as it is', () => {
  const text = 'x'.repeat(LIMIT);
  expect(loggedText(text, LIMIT)).toBe(text);
});

test('a text one over the limit is cut, and the limit counts the mark', () => {
  const logged = loggedText('x'.repeat(LIMIT + 1), LIMIT);
  expect(logged).toBe(`${'x'.repeat(KEPT)}${CUT_MARK}`);
  expect(logged).toHaveLength(LIMIT);
});

test('a limit shorter than the mark cuts without one', () => {
  expect(loggedText('abcdefgh', 5)).toBe('abcde');
});

test('a cut through a pair of surrogates leaves no lone half', () => {
  const text = `${'x'.repeat(KEPT - 1)}${PAIR}${'y'.repeat(LIMIT)}`;
  const logged = loggedText(text, LIMIT);
  expect(logged).toBe(`${'x'.repeat(KEPT - 1)}\uFFFD${CUT_MARK}`);
  expect(logged.isWellFormed()).toBe(true);
});

test.each([
  ['a lone high half', 'a\ud83db', 'a\uFFFDb'],
  ['a lone low half', 'a\ude00b', 'a\uFFFDb'],
  ['a null character', 'a\u0000b', 'a\uFFFDb'],
])('%s becomes the replacement character', (_name, text, logged) => {
  expect(loggedText(text, LIMIT)).toBe(logged);
});

test('a whole pair of surrogates is kept', () => {
  expect(loggedText(`a${PAIR}b`, LIMIT)).toBe(`a${PAIR}b`);
});

test('an empty text stays empty', () => {
  expect(loggedText('', LIMIT)).toBe('');
});
