import { describe, expect, test } from 'vitest';
import { isServiceKey } from '../../src/tools/service-key.ts';

const FIRST_VISIBLE = 0x21;
const LAST_VISIBLE = 0x7e;
const LAST_CODE_UNIT = 0xffff;

/** Made-up keys with the character at the start, inside and at the end. */
function keysWith(character: string): string[] {
  return [`${character}sk-test`, `sk-${character}test`, `sk-test${character}`];
}

function characterRange(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, index) => String.fromCharCode(first + index));
}

describe('isServiceKey', () => {
  test('takes a key of visible ASCII characters', () => {
    expect(isServiceKey('sk-test_0123.ABC~!"/\\')).toBe(true);
  });

  test.each([
    ['a space at the start', ' sk-test'],
    ['a space at the end', 'sk-test '],
    ['a tab at the start', '\tsk-test'],
    ['a tab at the end', 'sk-test\t'],
    ['a space inside', 'sk test'],
    ['a tab inside', 'sk\ttest'],
    ['a line feed inside', 'sk\ntest'],
    ['a line feed at the end', 'sk-test\n'],
    ['a carriage return', 'sk\rtest'],
    ['a null character', 'sk\u0000test'],
    ['another control character', 'sk\u0007test'],
    ['the delete character', 'sk\u007Ftest'],
    ['a control character past ASCII', 'sk\u0080test'],
    ['a letter with an accent', 'sk\u00E9test'],
    ['a Cyrillic letter', 'sk\u0436test'],
    ['a character past the basic plane', 'sk\u{1F511}test'],
    ['half of a surrogate pair', 'sk\uD83Dtest'],
    ['a line separator', 'sk\u2028test'],
    ['a byte order mark', '\uFEFFsk-test'],
    ['nothing in it', ''],
  ])('refuses a key with %s', (_, key) => {
    expect(isServiceKey(key)).toBe(false);
  });

  test('takes a character only from U+0021 to U+007E, wherever in the key it is', () => {
    const wrong: string[] = [];
    for (let unit = 0; unit <= LAST_CODE_UNIT; unit++) {
      const isVisible = unit >= FIRST_VISIBLE && unit <= LAST_VISIBLE;
      for (const key of keysWith(String.fromCharCode(unit))) {
        if (isServiceKey(key) !== isVisible) wrong.push(`${unit.toString(16)} in ${key}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  // What the rule is for: the header a service gets holds the key the user gave.
  test('every character it takes is carried by a request header unchanged', () => {
    const keys = characterRange(FIRST_VISIBLE, LAST_VISIBLE).flatMap(keysWith);
    const changed = keys.filter((key) => {
      const headers = new Headers({ 'x-api-key': key, authorization: `Bearer ${key}` });
      const isKept = headers.get('x-api-key') === key;
      return !isKept || headers.get('authorization') !== `Bearer ${key}`;
    });
    expect(keys.length).toBeGreaterThan(0);
    expect(changed).toEqual([]);
  });
});
