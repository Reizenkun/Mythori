import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { CHOICE_FILE, readChoice, recordChoice } from '../../system/choice.ts';
import { removeTemporaryFolders, temporaryFolder } from '../temporary-folder.ts';

const IS_WINDOWS = process.platform === 'win32';

// Letters of three scripts and a space: kept only when the record is written and read as UTF-8.
const NON_LATIN_NAME = 'αβγ жзи 字';

const FULL_PATH_WITH_NULL = IS_WINDOWS ? 'C:\\a\u0000b' : '/a\u0000b';

const UNREADABLE_RECORDS = [
  { name: 'text that is not JSON', text: 'not json', reason: `${CHOICE_FILE} is not JSON` },
  { name: 'a list', text: '[]', reason: `${CHOICE_FILE} holds no JSON object` },
  { name: 'null', text: 'null', reason: `${CHOICE_FILE} holds no JSON object` },
  { name: 'a number', text: '5', reason: `${CHOICE_FILE} holds no JSON object` },
  { name: 'no data folder', text: '{}', reason: `${CHOICE_FILE} names no data folder as text` },
  {
    name: 'a data folder that is no text',
    text: '{"dataFolder":5}',
    reason: `${CHOICE_FILE} names no data folder as text`,
  },
  {
    name: 'a data folder that is not a full path',
    text: '{"dataFolder":"data"}',
    reason: `${CHOICE_FILE} names a data folder that is not a full path`,
  },
  {
    name: 'a data folder with a name no folder can have',
    text: JSON.stringify({ dataFolder: FULL_PATH_WITH_NULL }),
    reason: `${CHOICE_FILE} names a data folder with a name no folder can have`,
  },
];

afterEach(removeTemporaryFolders);

interface Setup {
  root: string;
  serviceFolder: string;
  folder: string;
}

// A temporary root with the shell's service folder and a standing data folder.
async function setUp(): Promise<Setup> {
  const root = await temporaryFolder();
  const serviceFolder = join(root, 'service');
  await mkdir(serviceFolder);
  const folder = join(root, 'data');
  await mkdir(folder);
  return { root, serviceFolder, folder };
}

function recordText(folder: string): string {
  return `${JSON.stringify({ dataFolder: folder })}\n`;
}

async function writeRecord(serviceFolder: string, text: string): Promise<void> {
  await writeFile(join(serviceFolder, CHOICE_FILE), text, 'utf8');
}

describe('recordChoice', () => {
  test('records the folder as one JSON line, which readChoice then reads', async () => {
    const { serviceFolder, folder } = await setUp();
    await recordChoice(serviceFolder, folder);
    const text = await readFile(join(serviceFolder, CHOICE_FILE), 'utf8');
    expect(text).toBe(recordText(folder));
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'chosen', folder });
  });

  test('records over an earlier choice', async () => {
    const { root, serviceFolder, folder } = await setUp();
    const later = join(root, 'later');
    await mkdir(later);
    await recordChoice(serviceFolder, folder);
    await recordChoice(serviceFolder, later);
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'chosen', folder: later });
  });

  test('makes the service folder when it does not stand yet', async () => {
    const { root, folder } = await setUp();
    const serviceFolder = join(root, 'not-yet', 'service');
    await recordChoice(serviceFolder, folder);
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'chosen', folder });
  });

  test('leaves no draft beside the record', async () => {
    const { serviceFolder, folder } = await setUp();
    await recordChoice(serviceFolder, folder);
    expect(await readdir(serviceFolder)).toEqual([CHOICE_FILE]);
  });

  test('rejects when the record cannot be put in place, and leaves no draft', async () => {
    const { serviceFolder, folder } = await setUp();
    await mkdir(join(serviceFolder, CHOICE_FILE));
    await expect(recordChoice(serviceFolder, folder)).rejects.toThrow();
    expect(await readdir(serviceFolder)).toEqual([CHOICE_FILE]);
  });

  test('rejects when the record does not read back as the chosen folder', async () => {
    const { root, serviceFolder } = await setUp();
    const gone = join(root, 'gone');
    const recording = recordChoice(serviceFolder, gone);
    await expect(recording).rejects.toThrow(
      `${CHOICE_FILE} does not read back as the chosen folder`,
    );
  });

  test('keeps a non-Latin folder byte for byte', async () => {
    const { root, serviceFolder } = await setUp();
    const folder = join(root, NON_LATIN_NAME);
    await mkdir(folder);
    await recordChoice(serviceFolder, folder);
    const bytes = await readFile(join(serviceFolder, CHOICE_FILE));
    expect(bytes.equals(Buffer.from(recordText(folder), 'utf8'))).toBe(true);
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'chosen', folder });
  });
});

describe('readChoice', () => {
  test('tells none when nothing is recorded', async () => {
    const { serviceFolder } = await setUp();
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'none' });
  });

  test('tells none when the service folder does not stand', async () => {
    const { root } = await setUp();
    expect(await readChoice(join(root, 'not-yet'))).toEqual({ kind: 'none' });
  });

  test('tells a recorded folder that does not stand as missing', async () => {
    const { root, serviceFolder } = await setUp();
    const folder = join(root, 'gone');
    await writeRecord(serviceFolder, recordText(folder));
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'missing', folder });
  });

  test('tells a recorded folder where a file stands as missing', async () => {
    const { root, serviceFolder } = await setUp();
    const folder = join(root, 'file.txt');
    await writeFile(folder, 'x');
    await writeRecord(serviceFolder, recordText(folder));
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'missing', folder });
  });

  test.each(UNREADABLE_RECORDS)('tells $name as unreadable, with the reason', async (row) => {
    const { serviceFolder } = await setUp();
    await writeRecord(serviceFolder, row.text);
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'unreadable', reason: row.reason });
  });

  test('tells a record it cannot read as unreadable, with the code', async () => {
    const { serviceFolder } = await setUp();
    await mkdir(join(serviceFolder, CHOICE_FILE));
    expect(await readChoice(serviceFolder)).toEqual({ kind: 'unreadable', reason: 'EISDIR' });
  });
});
