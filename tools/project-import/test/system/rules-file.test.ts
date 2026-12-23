import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  removeTemporaryFolders,
  temporaryFolder,
} from '@mythori/machine/src/test-temporary-folder/index.ts';
import { afterEach, expect, test } from 'vitest';
import { readRulesFile } from '../../src/system/rules-file.ts';

afterEach(removeTemporaryFolders);

const RULES = {
  menu: {
    forbiddenCharacters: ['#'],
    replacements: [{ character: '#', replacement: '＃', where: 'anywhere' }],
  },
  看板: { capacity: { perMessage: { glyphs: 30 } } },
};
const JSON_TEXT = JSON.stringify(RULES);

async function fileOf(content: string | Uint8Array): Promise<string> {
  const path = join(await temporaryFolder(), 'rules.json');
  await writeFile(path, content);
  return path;
}

test.each([
  ['a file as it is', JSON_TEXT],
  ['a file that begins with a byte-order mark', `\uFEFF${JSON_TEXT}`],
])('reads %s', async (_, content) => {
  expect(await readRulesFile(await fileOf(content))).toEqual({ kind: 'read', rules: RULES });
});

test('refuses a file that is not there', async () => {
  const path = join(await temporaryFolder(), 'rules.json');
  const read = await readRulesFile(path);
  expect(read).toMatchObject({ kind: 'refused', reason: expect.stringContaining('ENOENT') });
  expect(read).toMatchObject({ reason: expect.stringContaining(path) });
});

test.each([
  ['a text that is not JSON', '{ menu: }'],
  ['an empty file', ''],
  ['a file in another encoding', Buffer.from(`\uFEFF${JSON_TEXT}`, 'utf16le')],
])('refuses %s', async (_, content) => {
  const read = await readRulesFile(await fileOf(content));
  expect(read).toMatchObject({
    kind: 'refused',
    reason: expect.stringContaining('is not JSON in UTF-8: '),
  });
});

test('refuses rules in a wrong form, and names the place of each fault', async () => {
  const wrong = {
    menu: {
      forbiddenLetters: ['#'],
      replacements: [{ character: '#', replacement: '＃', where: 'last' }],
    },
    talk: { capacity: { perMessage: { glyphs: 0 } } },
  };
  const read = await readRulesFile(await fileOf(JSON.stringify(wrong)));
  const reason = read.kind === 'refused' ? read.reason : '';
  expect(reason).toMatch(/^ {3}menu\.replacements\.0\.where: ./m);
  expect(reason).toMatch(/^ {3}menu: .*forbiddenLetters/m);
  expect(reason).toMatch(/^ {3}talk\.capacity\.perMessage\.glyphs: ./m);
});

test('refuses a file that is no list of places by name', async () => {
  const read = await readRulesFile(await fileOf('["menu"]'));
  expect(read).toMatchObject({ reason: expect.stringMatching(/^ {3}the whole file: ./m) });
});
