import { inspect } from 'node:util';
import { describe, expect, test } from 'vitest';
import { masterKeyFromText, randomMasterKey } from '../../tools/master-key.ts';
import type { MasterKey } from '../../types/keys.ts';

const MASTER_KEY_BYTES = 32;
const KEY_HEX = '9f3c0a7e5b1d8264c4e7a90b3f12d6587ac0e9b4126f3d8a5c7e0b9d2f41a6c3';
const KEY_BYTES = Buffer.from(KEY_HEX, 'hex');
const KEY_BASE64 = KEY_BYTES.toString('base64');
const EXPECTED_FORM = '64 hexadecimal characters';

const REFUSED_TEXTS: ReadonlyArray<readonly [string, string]> = [
  ['62 characters', KEY_HEX.slice(0, 62)],
  ['66 characters', `${KEY_HEX}ab`],
  ['an odd length', KEY_HEX.slice(0, 63)],
  ['a character that is not hexadecimal at the start', `g${KEY_HEX.slice(1)}`],
  [
    'a character that is not hexadecimal in the middle',
    `${KEY_HEX.slice(0, 32)}g${KEY_HEX.slice(33)}`,
  ],
  ['a character that is not hexadecimal at the end', `${KEY_HEX.slice(0, 63)}g`],
  ['a leading space', ` ${KEY_HEX}`],
  ['a trailing newline', `${KEY_HEX}\n`],
  ['0x in front', `0x${KEY_HEX}`],
  ['the base64 of 32 bytes', KEY_BASE64],
];

const PRINTERS: ReadonlyArray<readonly [string, (key: MasterKey) => string]> = [
  ['inspect', (key) => inspect(key)],
  ['JSON.stringify', (key) => JSON.stringify(key)],
  ['String', (key) => String(key)],
  ['a template string', (key) => `${key}`],
];

function refusalOf(text: string): Error {
  try {
    masterKeyFromText(text);
  } catch (error) {
    return error as Error;
  }
  throw new Error('the text was taken for a master key');
}

describe('masterKeyFromText', () => {
  test('gives a key whose bytes are the 32 bytes the text writes', () => {
    expect(masterKeyFromText(KEY_HEX).export()).toEqual(KEY_BYTES);
  });

  test('reads upper-case letters as the same bytes', () => {
    const upperCase = KEY_HEX.toUpperCase();
    expect(upperCase).not.toBe(KEY_HEX);
    expect(masterKeyFromText(upperCase).export()).toEqual(KEY_BYTES);
  });

  test.each(REFUSED_TEXTS)(
    'refuses %s with a message that names the form and not the text',
    (_name, text) => {
      const error = refusalOf(text);
      expect(error.message).toContain(EXPECTED_FORM);
      expect(error.message).not.toContain(text.trim());
    },
  );

  test('refuses the empty string', () => {
    expect(() => masterKeyFromText('')).toThrow(EXPECTED_FORM);
  });
});

describe('randomMasterKey', () => {
  test('gives 32 bytes, and two calls give two keys', () => {
    const first = randomMasterKey();
    const second = randomMasterKey();
    expect(first.export()).toHaveLength(MASTER_KEY_BYTES);
    expect(first.equals(second)).toBe(false);
  });
});

describe('a printed master key', () => {
  test.each(PRINTERS)('%s holds neither its hex nor its base64', (_name, print) => {
    const printed = print(masterKeyFromText(KEY_HEX));
    expect(printed.toLowerCase()).not.toContain(KEY_HEX);
    expect(printed).not.toContain(KEY_BASE64);
  });
});
