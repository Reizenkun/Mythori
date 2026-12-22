import { inspect } from 'node:util';
import { describe, expect, test } from 'vitest';
import { masterKeyFromText, randomMasterKey } from '../../tools/master-key.ts';
import {
  decryptServiceKey,
  encryptServiceKey,
  KeyUnreadableError,
} from '../../tools/service-key.ts';
import type { MasterKey } from '../../types/keys.ts';

const MASTER_KEY_HEX = '0d9e6b3a71c4f82e5a0b9c7d3e1f4a6b8c2d0e5f7a9b1c3d4e6f8a0b2c4d6e8f';
const MASTER_KEY = masterKeyFromText(MASTER_KEY_HEX);
const PREFIX = 'v1:';
// The vector (12) and the tag (16) stored around the ciphertext.
const ADDED_BYTES = 28;
// Base64 writes every 3 bytes, the last ones padded, as 4 characters.
const BASE64_GROUP_BYTES = 3;
const BASE64_GROUP_CHARACTERS = 4;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REPLACEMENTS = `${BASE64_ALPHABET}=: `;
const EXTENSIONS = ['A', '=', '\n', 'AAAA'];
// A piece of base64 shorter than this can turn up in a stack trace by chance.
const DISTINCT_CHARACTERS = 8;

const KEY_OF_24 = 'sk-test-0123456789abcdef';
const ROUND_TRIP_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['1 character', 'k'],
  ['24 characters', KEY_OF_24],
  ['4,096 characters', 'abcdefghijklmnopqrstuvwxyz012345'.repeat(128)],
  [
    'mixed scripts',
    String.fromCodePoint(0x6b, 0x436, 0x5d0, 0x3b1, 0x3042, 0x9375, 0x1f511, 0x1d11e),
  ],
];
// Past the first: one character can turn up in base64 by chance.
const HIDDEN_KEYS = ROUND_TRIP_KEYS.slice(1);

// Two bytes each in UTF-8, so keys of 1, 2 and 3 characters end their stored texts with no
// padding, one = and two =; and a message or a stack trace, all ASCII, never holds them by chance.
const SHORT_KEYS: ReadonlyArray<readonly [number, string]> = [
  [1, String.fromCodePoint(0x3a9)],
  [2, String.fromCodePoint(0x3a9, 0x436)],
  [3, String.fromCodePoint(0x3a9, 0x436, 0x5d0)],
];

const STORED = encryptServiceKey(MASTER_KEY, KEY_OF_24).cipher;
const STORED_BODY = STORED.slice(PREFIX.length);

function base64Characters(bytes: number): number {
  return BASE64_GROUP_CHARACTERS * Math.ceil(bytes / BASE64_GROUP_BYTES);
}

function paddingOf(cipher: string): string {
  return cipher.slice(cipher.replace(/=+$/, '').length);
}

// The last character before the padding carries bits no byte uses, and base64 writes them as 0:
// the next character of the alphabet differs only in the lowest of them.
function withUnusedBitSet(cipher: string): string {
  const lastIndex = cipher.replace(/=+$/, '').length - 1;
  const value = BASE64_ALPHABET.indexOf(cipher.charAt(lastIndex));
  const changed = BASE64_ALPHABET.charAt(value + 1);
  return `${cipher.slice(0, lastIndex)}${changed}${cipher.slice(lastIndex + 1)}`;
}

/** The error decryptServiceKey refuses the stored text with; any other outcome fails the test. */
function refusalOf(cipher: string, masterKey: MasterKey = MASTER_KEY): KeyUnreadableError {
  try {
    decryptServiceKey(masterKey, cipher);
  } catch (error) {
    if (error instanceof KeyUnreadableError) {
      return error;
    }
    throw new Error(`refused with another error: ${JSON.stringify(cipher)}`, { cause: error });
  }
  throw new Error(`accepted: ${JSON.stringify(cipher)}`);
}

/** What a refusal must not show: the service key, the master key and the stored body. */
function secretsOf(serviceKey: string, cipher: string): string[] {
  const secrets = [serviceKey, MASTER_KEY_HEX];
  const body = cipher.slice(PREFIX.length);
  const isBodyDistinct = body.length >= DISTINCT_CHARACTERS;
  if (isBodyDistinct) {
    secrets.push(body);
  }
  return secrets;
}

function expectNoneShown(error: KeyUnreadableError, secrets: readonly string[]): void {
  const shown = [error.message, inspect(error)];
  for (const text of shown) {
    for (const secret of secrets) {
      expect(text).not.toContain(secret);
    }
  }
}

describe('encryptServiceKey and decryptServiceKey', () => {
  test.each(ROUND_TRIP_KEYS)('a key of %s comes back from its stored text', (_name, serviceKey) => {
    const { cipher } = encryptServiceKey(MASTER_KEY, serviceKey);
    const keyBytes = Buffer.byteLength(serviceKey, 'utf8');
    expect(decryptServiceKey(MASTER_KEY, cipher)).toBe(serviceKey);
    expect(cipher.startsWith(PREFIX)).toBe(true);
    expect(cipher).toHaveLength(PREFIX.length + base64Characters(ADDED_BYTES + keyBytes));
  });

  test.each(HIDDEN_KEYS)('the stored text of a key of %s does not hold it', (_name, serviceKey) => {
    expect(encryptServiceKey(MASTER_KEY, serviceKey).cipher).not.toContain(serviceKey);
  });

  test('two encryptions of one key differ, and both come back', () => {
    const first = encryptServiceKey(MASTER_KEY, KEY_OF_24).cipher;
    const second = encryptServiceKey(MASTER_KEY, KEY_OF_24).cipher;
    expect(first).not.toBe(second);
    expect(decryptServiceKey(MASTER_KEY, first)).toBe(KEY_OF_24);
    expect(decryptServiceKey(MASTER_KEY, second)).toBe(KEY_OF_24);
  });
});

describe('a stored text that is not authentic', () => {
  test('read with another master key, it is refused with both causes named', () => {
    const otherMasterKey = randomMasterKey();
    const error = refusalOf(STORED, otherMasterKey);
    expect(error.reason).toBe('not_authentic');
    expect(error.message).toContain('another master key');
    expect(error.message).toContain('changed after it was stored');
    expect(error.cause).toBeInstanceOf(Error);
    const otherHex = otherMasterKey.export().toString('hex');
    expectNoneShown(error, [...secretsOf(KEY_OF_24, STORED), otherHex]);
  });

  test('the refusal is printed under its own class name', () => {
    const error = refusalOf(STORED, randomMasterKey());
    expect(error.name).toBe('KeyUnreadableError');
    expect(String(error)).toBe(`KeyUnreadableError: ${error.message}`);
    expect(inspect(error).startsWith('KeyUnreadableError: ')).toBe(true);
  });

  test('the short keys end their stored texts in the three padding shapes', () => {
    const paddings = SHORT_KEYS.map(([, serviceKey]) => {
      return paddingOf(encryptServiceKey(MASTER_KEY, serviceKey).cipher);
    });
    expect(paddings).toEqual(['', '=', '==']);
  });

  test.each(SHORT_KEYS)(
    'every change of one character in the stored text of a key of length %i is refused',
    (_characters, serviceKey) => {
      const { cipher } = encryptServiceKey(MASTER_KEY, serviceKey);
      for (let i = 0; i < cipher.length; i++) {
        for (const character of REPLACEMENTS) {
          if (character === cipher.charAt(i)) {
            continue;
          }
          const changed = `${cipher.slice(0, i)}${character}${cipher.slice(i + 1)}`;
          expectNoneShown(refusalOf(changed), secretsOf(serviceKey, changed));
        }
      }
    },
  );

  test.each(SHORT_KEYS)(
    'every cut and every extension of the stored text of a key of length %i is refused',
    (_characters, serviceKey) => {
      const { cipher } = encryptServiceKey(MASTER_KEY, serviceKey);
      const cuts = Array.from({ length: cipher.length }, (_, end) => cipher.slice(0, end));
      const extensions = EXTENSIONS.map((extension) => `${cipher}${extension}`);
      for (const changed of [...cuts, ...extensions]) {
        expectNoneShown(refusalOf(changed), secretsOf(serviceKey, changed));
      }
    },
  );
});

describe('a stored text in no known form', () => {
  const unknownForms: ReadonlyArray<readonly [string, string]> = [
    ['the empty string', ''],
    ['a text without the prefix', STORED_BODY],
    ['another prefix', `v2:${STORED_BODY}`],
    ['a last character with an unused bit set', withUnusedBitSet(STORED)],
    ['a body of 27 bytes', `${PREFIX}${Buffer.alloc(ADDED_BYTES - 1).toString('base64')}`],
  ];

  test.each(unknownForms)('%s is refused as unknown_format', (_name, cipher) => {
    const error = refusalOf(cipher);
    expect(error.reason).toBe('unknown_format');
    expectNoneShown(error, secretsOf(KEY_OF_24, cipher));
  });

  test('a last character with an unused bit set reads as the same bytes', () => {
    const changed = withUnusedBitSet(STORED);
    expect(changed).not.toBe(STORED);
    const changedBytes = Buffer.from(changed.slice(PREFIX.length), 'base64');
    expect(changedBytes).toEqual(Buffer.from(STORED_BODY, 'base64'));
  });
});

describe('a stored key a request header cannot carry', () => {
  test('is refused in words that ask for the key again', () => {
    const error = new KeyUnreadableError('not_sendable');
    expect(error.reason).toBe('not_sendable');
    expect(error.message).toBe(
      'the stored service key holds a character a request header cannot carry; enter the key again',
    );
  });
});

describe('the hint', () => {
  const outsideBasicPlane = String.fromCodePoint(0x1f511, 0x1d11e, 0x10348, 0x1f600);

  test('of a key of 8 characters is its last 4', () => {
    expect(encryptServiceKey(MASTER_KEY, 'abcdefgh').hint).toBe('efgh');
  });

  test('of a key of 7 characters is empty', () => {
    expect(encryptServiceKey(MASTER_KEY, 'abcdefg').hint).toBe('');
  });

  test('of a key ending outside the basic plane is 4 whole characters', () => {
    const serviceKey = `abcd${outsideBasicPlane}`;
    expect(encryptServiceKey(MASTER_KEY, serviceKey).hint).toBe(outsideBasicPlane);
  });

  test('counts characters, not UTF-16 units: 7 characters in 11 units give none', () => {
    const serviceKey = `abc${outsideBasicPlane}`;
    expect(serviceKey).toHaveLength(11);
    expect(encryptServiceKey(MASTER_KEY, serviceKey).hint).toBe('');
  });
});
