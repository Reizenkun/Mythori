import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptServiceKey, masterKeyFromText } from '@mythori/data/keys/index.ts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  CIPHER_FORM,
  jsonOf,
  keysIn,
  nameOfKey,
  piecesOfKey,
  searchFiles,
  shown,
} from './scans.ts';

const MASTER_KEY = masterKeyFromText('6'.repeat(64));

// Made up; the second one is written otherwise by JSON and in an address.
const TWO_KEYS = { first: 'made-up-key-0123456789', second: '"/"/"/"/"/' };

function cipherOf(characters: number): string {
  return encryptServiceKey(MASTER_KEY, 'k'.repeat(characters)).cipher;
}

describe('piecesOfKey', () => {
  test('gives every stretch of 8 characters of a plain key', () => {
    const key = 'made-up-key-0123456789';
    const pieces = piecesOfKey(key);
    expect(pieces).toHaveLength(key.length - 7);
    expect(pieces).toContain('made-up-');
    expect(pieces).toContain('23456789');
  });

  test('gives the pieces of the JSON form and the percent form too', () => {
    const pieces = piecesOfKey('0123"456/789');
    expect(pieces).toContain('0123"456');
    expect(pieces).toContain('0123\\"45');
    expect(pieces).toContain('456%2F78');
  });

  test('refuses a key of 7 characters', () => {
    expect(() => piecesOfKey('1234567')).toThrow('a key of 7 characters has no piece of 8');
  });
});

describe('keysIn', () => {
  const { first, second } = TWO_KEYS;
  test.each([
    { name: 'a piece of one key', text: `a ${first.slice(3, 11)} b`, found: ['first'] },
    { name: 'a key as JSON writes it', text: JSON.stringify({ second }), found: ['second'] },
    { name: 'a key in an address', text: `/${encodeURIComponent(second)}`, found: ['second'] },
    { name: 'both keys', text: `${second} ${first}`, found: ['first', 'second'] },
    { name: 'less than a piece', text: `a ${first.slice(0, 7)} b`, found: [] },
  ])('$name: $found', ({ text, found }) => {
    expect(keysIn(text, TWO_KEYS)).toEqual(found);
  });
});

describe('nameOfKey', () => {
  test.each([
    { name: 'a whole key', value: TWO_KEYS.second, found: 'second' },
    { name: 'a piece of a key', value: TWO_KEYS.first.slice(3, 11), found: 'first' },
    { name: 'another text', value: 'another text', found: 'unknown' },
    { name: 'null', value: null, found: 'none' },
  ])('$name: $found', ({ value, found }) => {
    expect(nameOfKey(value, TWO_KEYS)).toBe(found);
  });
});

describe('shown', () => {
  const { first, second } = TWO_KEYS;
  const held = 'a text that holds a piece of a key:';
  test.each([
    { name: 'a text with no key', text: 'bad_response', given: 'bad_response' },
    { name: 'less than a piece', text: first.slice(0, 7), given: first.slice(0, 7) },
    { name: 'null', text: null, given: null },
    { name: 'a piece of a key', text: `x ${first.slice(3, 11)}`, given: `${held} first` },
    { name: 'a key as JSON writes it', text: JSON.stringify(second), given: `${held} second` },
    { name: 'a key in an address', text: encodeURIComponent(second), given: `${held} second` },
    { name: 'two keys', text: `${second} ${first}`, given: `${held} first, second` },
  ])('gives $name as $given', ({ text, given }) => {
    expect(shown(text, TWO_KEYS)).toBe(given);
  });
});

describe('jsonOf', () => {
  test('reads a text that is JSON', () => {
    expect(jsonOf('{"state":"ready"}', 'a route')).toEqual({ state: 'ready' });
  });

  test('tells a text that is no JSON by its length alone', () => {
    const { first } = TWO_KEYS;
    const told = new Error(`a route gave ${first.length} characters that are no JSON`);
    expect(() => jsonOf(first, 'a route')).toThrow(told);
  });
});

describe('CIPHER_FORM', () => {
  test.each([
    { name: 'a stored key of 30 characters', text: cipherOf(30), isCipher: true },
    { name: 'the shortest stored key', text: cipherOf(1), isCipher: true },
    { name: 'words about a version', text: 'api v1: models', isCipher: false },
    { name: 'an address', text: 'http://127.0.0.1:1/v1/models', isCipher: false },
    { name: "a field's name", text: 'keyCipher', isCipher: false },
  ])('$name: $isCipher', ({ text, isCipher }) => {
    expect(CIPHER_FORM.test(text)).toBe(isCipher);
  });
});

describe('searchFiles', () => {
  // No UTF-8: a file read as text would change these bytes.
  const filler = Buffer.alloc(1000, 0xff);
  const edges = Buffer.concat([
    Buffer.from('start-needle'),
    filler,
    Buffer.from('middle-needle'),
    filler,
    Buffer.from('end-needle'),
  ]);
  const nested = Buffer.from('a nested-needle here');
  let folder: string;
  let edgesFile: string;
  let nestedFile: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'mythori-scans-'));
    edgesFile = join(folder, 'edges.bin');
    nestedFile = join(folder, 'inner', 'deep', 'nested.txt');
    await mkdir(join(folder, 'inner', 'deep'), { recursive: true });
    await writeFile(edgesFile, edges);
    await writeFile(nestedFile, nested);
    await writeFile(join(folder, 'filler.bin'), filler);
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  test.each(['start-needle', 'middle-needle', 'end-needle'])('finds the %s', async (needle) => {
    const { hits } = await searchFiles(folder, [needle]);
    expect(hits).toEqual([{ file: edgesFile, needle }]);
  });

  test('finds a needle in a nested folder', async () => {
    const { hits } = await searchFiles(folder, ['nested-needle']);
    expect(hits).toEqual([{ file: nestedFile, needle: 'nested-needle' }]);
  });

  test('finds every needle of one file', async () => {
    const { hits } = await searchFiles(folder, ['end-needle', 'start-needle']);
    expect(hits).toEqual([
      { file: edgesFile, needle: 'end-needle' },
      { file: edgesFile, needle: 'start-needle' },
    ]);
  });

  test('finds no needle that is not there', async () => {
    const { hits } = await searchFiles(folder, ['absent-needle']);
    expect(hits).toEqual([]);
  });

  test('counts the files and their bytes', async () => {
    const { files, bytes } = await searchFiles(folder, ['absent-needle']);
    expect(files).toBe(3);
    expect(bytes).toBe(edges.length + nested.length + filler.length);
  });

  test('looks for the needles it was called with', async () => {
    const needles = ['absent-needle'];
    const search = searchFiles(folder, needles);
    needles[0] = 'start-needle';
    expect((await search).hits).toEqual([]);
  });

  test.each([{ needles: [] }, { needles: ['start-needle', ''] }])(
    'refuses $needles',
    async ({ needles }) => {
      await expect(searchFiles(folder, needles)).rejects.toThrow('none of them empty');
    },
  );

  test('fails on a folder that does not exist, naming it', async () => {
    const missing = join(folder, 'missing');
    await expect(searchFiles(missing, ['start-needle'])).rejects.toThrow(
      `cannot read ${missing}: Error: ENOENT`,
    );
  });
});
