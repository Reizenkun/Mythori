import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fileSha256, pinnedNode } from '../../src/system/node-program.ts';

const VERSION = 'v1.2.3';
// The sha256 of the three letters "abc", the example of the standard that defines it.
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const OTHER_SHA256 = '0'.repeat(64);

let folder: string;
let program: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mythori-node-program-'));
  program = join(folder, 'node.exe');
  await writeFile(program, 'abc');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test("fileSha256 gives the sha256 of the file's bytes", async () => {
  expect(await fileSha256(program)).toBe(ABC_SHA256);
});

test('pinnedNode gives the program of the pinned version and bytes', async () => {
  const node = await pinnedNode(program, VERSION, { version: VERSION, sha256: ABC_SHA256 });
  expect(node).toEqual({ program, version: VERSION, sha256: ABC_SHA256 });
});

test('pinnedNode refuses other bytes, and tells both hashes', async () => {
  const taking = pinnedNode(program, VERSION, { version: VERSION, sha256: OTHER_SHA256 });
  await expect(taking).rejects.toThrow(ABC_SHA256);
  await expect(taking).rejects.toThrow(OTHER_SHA256);
});

test('pinnedNode refuses another version and does not read the file', async () => {
  const absent = join(folder, 'absent.exe');
  const taking = pinnedNode(absent, 'v9.9.9', { version: VERSION, sha256: ABC_SHA256 });
  await expect(taking).rejects.toThrow(`the stage takes Node ${VERSION}, and ${absent} is v9.9.9`);
});

test('pinnedNode names a file it cannot read', async () => {
  const absent = join(folder, 'absent.exe');
  const taking = pinnedNode(absent, VERSION, { version: VERSION, sha256: ABC_SHA256 });
  await expect(taking).rejects.toThrow(absent);
});

test('pinnedNode holds the program to the pin as it was given', async () => {
  const pin = { version: VERSION, sha256: ABC_SHA256 };
  const taking = pinnedNode(program, VERSION, pin);
  pin.sha256 = OTHER_SHA256;
  expect((await taking).sha256).toBe(ABC_SHA256);
});
