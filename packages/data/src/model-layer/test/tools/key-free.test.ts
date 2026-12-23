import { describe, expect, test } from 'vitest';
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import { KEY_MARK, rememberKey, withoutKey, withoutKeyOf } from '../../tools/key-free.ts';
import { HOSTILE_LIMIT_MS } from '../elapsed.ts';
import { processorMs } from '../processor-time.ts';

// Made-up keys: one shaped like a service's, and one with every character an encoder may escape.
const PLAIN = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
const AWKWARD = `mk/9+pr~f="q\\<&>7f!3e(8d)1*c5'b2a`;

const HOSTILE_CHARACTERS = 400_000;
const LONGEST_KEY_CHARACTERS = 4096;
const HOSTILE_TEST_TIMEOUT_MS = 60_000;
// Windows counts a thread's time in steps of about 16 ms; five readings took 437 ms in a trial.
const COUNTED_MS = 50;

/** Cleans the text of the key; a second pass must find nothing left to clean. */
function cleaned(text: string, key: string | null | undefined): string {
  const once = withoutKey(text, key);
  expect(withoutKey(once, key)).toBe(once);
  return once;
}

/** The message JSON.parse refuses the text with; any other outcome fails the test. */
function parseRefusal(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the text was read as JSON');
}

/** Each of the characters as a `\u` code. */
function withUnicodeCodes(text: string, characters: string, isUpperCase: boolean): string {
  let written = text;
  for (const character of characters) {
    const code = character.charCodeAt(0).toString(16).padStart(4, '0');
    written = written.replaceAll(character, `\\u${isUpperCase ? code.toUpperCase() : code}`);
  }
  return written;
}

/** Percent codes for every character but the letters, the digits and the ones kept. */
function percentEncoded(text: string, kept: string): string {
  const encoded = [...text].map((character) => {
    const isKept = /[A-Za-z0-9]/.test(character) || kept.includes(character);
    const code = character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
    return isKept ? character : `%${code}`;
  });
  return encoded.join('');
}

function withHtmlEntities(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Visible ASCII in no order, the same for the same seed. */
function mixedCharacters(length: number, seed: number): string {
  let state = seed;
  const characters = Array.from({ length }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return String.fromCharCode(0x21 + (Math.floor(state / 65_536) % 94));
  });
  return characters.join('');
}

describe('a key as it is', () => {
  test.each([
    ['inside a sentence', `the key ${PLAIN} is not valid`, 'the key [key] is not valid'],
    ['twice in a row', `<${PLAIN}${PLAIN}>`, '<[key]>'],
    ['alone', PLAIN, '[key]'],
    ['after the word of its header', `Bearer ${PLAIN}`, 'Bearer [key]'],
    ['cut to its first 8 characters', `invalid: ${PLAIN.slice(0, 8)}`, 'invalid: [key]'],
    ['cut to its last 9 characters', `${PLAIN.slice(-9)} is invalid`, '[key] is invalid'],
    ['cut to 10 characters of its middle', `(${PLAIN.slice(11, 21)})`, '([key])'],
    ['as a value of JSON', JSON.stringify({ error: PLAIN }), '{"error":"[key]"}'],
  ])('is taken out %s', (_, text, expected) => {
    expect(cleaned(text, PLAIN)).toBe(expected);
  });

  test.each([
    ['at the end of a text', `invalid: ${PLAIN.slice(0, 7)}`],
    ['inside a string of JSON', JSON.stringify({ error: `"${PLAIN.slice(0, 7)}` })],
  ])('cut to its first 7 characters stays %s', (_, text) => {
    expect(cleaned(text, PLAIN)).toBe(text);
  });

  test('is taken out of the words JSON.parse refuses it with', () => {
    const message = parseRefusal(`{"e": ${PLAIN}}`);
    expect(holdsPieceOf(message, PLAIN)).toBe(true);
    const text = cleaned(message, PLAIN);
    expect(text).toContain(KEY_MARK);
    expect(holdsPieceOf(text, PLAIN)).toBe(false);
  });

  test.each([
    ['a percent code', 'ab%41cdefgh12'],
    ['a unicode code', 'ab\\u0041cdef12'],
  ])('is taken out when it holds what reads as %s', (_, key) => {
    expect(cleaned(`the key ${key} is not valid`, key)).toBe('the key [key] is not valid');
  });
});

describe('a key written with escapes', () => {
  const inJson = JSON.stringify(AWKWARD);

  test.each([
    ['as it is', AWKWARD, '[key]'],
    ['as JSON', inJson, '"[key]"'],
    ['as JSON with its slashes escaped', inJson.replaceAll('/', '\\/'), '"[key]"'],
    ['as JSON made safe for a page', withUnicodeCodes(inJson, '<>&', false), '"[key]"'],
    ['the same in capital digits', withUnicodeCodes(inJson, '<>&', true), '"[key]"'],
    [
      'the same with its quotes as codes',
      withUnicodeCodes(inJson.replaceAll('\\"', '\\u0022'), "<>&'", false),
      '"[key]"',
    ],
  ])('is taken out %s', (_, text, expected) => {
    expect(cleaned(text, AWKWARD)).toBe(expected);
  });

  test.each([
    ['encodeURIComponent', encodeURIComponent(AWKWARD)],
    ['an encoder that keeps -_.~', percentEncoded(AWKWARD, '-_.~')],
    ['an encoder that keeps -_.*', percentEncoded(AWKWARD, '-_.*')],
    ['an encoder that keeps -_.', percentEncoded(AWKWARD, '-_.')],
    ['an encoder that keeps -_.~/', percentEncoded(AWKWARD, '-_.~/')],
    [
      'an encoder that writes small digits',
      percentEncoded(AWKWARD, '-_.~').replaceAll(/%../g, (code) => code.toLowerCase()),
    ],
  ])('is taken out of an address by %s', (_, text) => {
    expect(text).not.toBe(AWKWARD);
    expect(cleaned(text, AWKWARD)).toBe('[key]');
  });

  // Escapes are undone once: what lies between the escapes of the second writing stays.
  test('escaped twice, loses its stretches of 8 characters or more between the escapes', () => {
    const twice = JSON.stringify(JSON.stringify(AWKWARD));
    expect(cleaned(twice, AWKWARD)).toBe(String.raw`"\"[key]\\\"q\\[key]\""`);
  });

  test('with no character to escape, is taken out whole of JSON inside JSON', () => {
    const twice = JSON.stringify(JSON.stringify(PLAIN));
    expect(cleaned(twice, PLAIN)).toBe(String.raw`"\"[key]\""`);
  });

  // Entities are not undone: only what lies between them is found.
  test('with HTML entities, loses its stretches of 8 characters or more between them', () => {
    const expected = '[key]&quot;q\\&lt;&amp;&gt;[key]&#39;b2a';
    expect(cleaned(withHtmlEntities(AWKWARD), AWKWARD)).toBe(expected);
  });
});

describe('a text that stays as it is', () => {
  test.each([
    ['with percents and backslashes', 'C:\\temp\\u12 is 50% off, 100%25 \\u0041 %4 \\'],
    ['with nothing in it', ''],
    ['with the mark in it already', 'the key [key] is not valid'],
  ])('one without the key, %s', (_, text) => {
    expect(cleaned(text, PLAIN)).toBe(text);
  });

  test.each([
    ['of 7 characters', 'sk-4f9a'],
    ['that is empty', ''],
    ['that is null', null],
    ['that is undefined', undefined],
  ])('one with a key %s', (_, key) => {
    const text = `the key ${key} is not valid`;
    expect(cleaned(text, key)).toBe(text);
  });
});

describe('the key remembered for a model', () => {
  const text = `the key ${PLAIN} is not valid`;

  test('is taken out of a text of that model', () => {
    const model = {};
    rememberKey(model, PLAIN);
    expect(withoutKeyOf(model, text)).toBe('the key [key] is not valid');
  });

  test.each([
    ['a model not remembered', {}],
    ['null', null],
    ['a model known by its name alone', 'model-a'],
  ])('leaves the text as it is for %s', (_, model) => {
    expect(withoutKeyOf(model, text)).toBe(text);
  });

  test('leaves the text as it is when the key is under 8 characters', () => {
    const model = {};
    rememberKey(model, 'sk-4f9a');
    const withShortKey = 'the key sk-4f9a is not valid';
    expect(withoutKeyOf(model, withShortKey)).toBe(withShortKey);
  });
});

// The limit is on the processor time of the test's own thread, not on the clock: beside busy loops
// the clock counted 848 ms for a reading of 60 ms, while the thread's own time stays near the
// reading's, and a reading that tries every piece at every place takes seconds of it on any
// machine. The runner fails a test that returns after its timeout, so the rows have a long one.
describe('a long text is read in time', { timeout: HOSTILE_TEST_TIMEOUT_MS }, () => {
  const longKey = mixedCharacters(LONGEST_KEY_CHARACTERS, 1);
  const mixedText = mixedCharacters(HOSTILE_CHARACTERS, 2) + longKey;

  test.each([
    ['whole keys', PLAIN.repeat(HOSTILE_CHARACTERS / PLAIN.length), PLAIN, KEY_MARK],
    ['percent codes', '%41'.repeat(HOSTILE_CHARACTERS / 3), 'A'.repeat(PLAIN.length), KEY_MARK],
  ])('of %s', (_, text, key, expected) => {
    expect(text.length).toBeGreaterThan(HOSTILE_CHARACTERS - PLAIN.length);
    let result = '';
    const spent = processorMs(() => {
      result = withoutKey(text, key);
    });
    expect(result).toBe(expected);
    expect(spent).toBeLessThan(HOSTILE_LIMIT_MS);
  });

  test('of mixed characters, against a long key', () => {
    let result = '';
    const spent = processorMs(() => {
      result = withoutKey(mixedText, longKey);
    });
    expect(result.endsWith(KEY_MARK)).toBe(true);
    expect(spent).toBeLessThan(HOSTILE_LIMIT_MS);
  });

  test("the measure counts the processor's work, and only the reading's", () => {
    let counter = 0;
    const spentOnNothing = processorMs(() => {
      counter++;
    });
    expect(counter).toBe(1);
    expect(spentOnNothing).toBeLessThan(COUNTED_MS);
    const spentOnReadings = processorMs(() => {
      for (let i = 0; i < 5; i++) withoutKey(mixedText, longKey);
    });
    expect(spentOnReadings).toBeGreaterThanOrEqual(COUNTED_MS);
  });
});
