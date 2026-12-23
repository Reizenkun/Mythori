import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { CHOICE_FILE, readRecord, recordChoice } from '../../system/choice.ts';

const IS_WINDOWS = process.platform === 'win32';

// Letters of three scripts and a space: kept only when the record is written and read as UTF-8.
const NON_LATIN_NAME = 'αβγ жзи 字';

const FULL_PATH_WITH_NULL = IS_WINDOWS ? 'C:\\a\u0000b' : '/a\u0000b';
// A lone high unit: JSON writes it as an escape, and reading the record gives it back.
const LONE_UNIT = String.fromCharCode(0xd800);
const FULL_PATH_WITH_LONE_UNIT = IS_WINDOWS ? `C:\\a${LONE_UNIT}b` : `/a${LONE_UNIT}b`;
const NOT_A_FULL_PATH = `${CHOICE_FILE} names a data folder that is not a full path`;
const NO_FOLDER_NAME = `${CHOICE_FILE} names a data folder with a name no folder can have`;

// What the system tells of a file moved over a folder.
const MOVE_OVER_FOLDER_CODE = IS_WINDOWS ? 'EPERM' : 'EISDIR';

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
    reason: NOT_A_FULL_PATH,
  },
  {
    name: 'a data folder with a name no folder can have',
    text: JSON.stringify({ dataFolder: FULL_PATH_WITH_NULL }),
    reason: NO_FOLDER_NAME,
  },
  {
    name: 'a data folder that is not well-formed Unicode',
    text: JSON.stringify({ dataFolder: FULL_PATH_WITH_LONE_UNIT }),
    reason: NO_FOLDER_NAME,
  },
];

afterEach(removeTemporaryFolders);

interface Setup {
  root: string;
  serviceFolder: string;
  folder: string;
}

// A temporary root with the shell's service folder, and a data folder that need not stand: the
// record names it either way.
async function setUp(): Promise<Setup> {
  const root = await temporaryFolder();
  const serviceFolder = join(root, 'service');
  await mkdir(serviceFolder);
  return { root, serviceFolder, folder: join(root, 'data') };
}

function recordText(folder: string): string {
  return `${JSON.stringify({ dataFolder: folder })}\n`;
}

async function writeRecord(serviceFolder: string, text: string): Promise<void> {
  await writeFile(join(serviceFolder, CHOICE_FILE), text, 'utf8');
}

describe('recordChoice', () => {
  test('records the folder as one JSON line, which readRecord then names', async () => {
    const { serviceFolder, folder } = await setUp();
    await recordChoice(serviceFolder, folder);
    const text = await readFile(join(serviceFolder, CHOICE_FILE), 'utf8');
    expect(text).toBe(recordText(folder));
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder });
  });

  test('records a folder that does not stand', async () => {
    const { root, serviceFolder } = await setUp();
    const gone = join(root, 'gone');
    await recordChoice(serviceFolder, gone);
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder: gone });
  });

  test('records over an earlier choice', async () => {
    const { root, serviceFolder, folder } = await setUp();
    const later = join(root, 'later');
    await recordChoice(serviceFolder, folder);
    await recordChoice(serviceFolder, later);
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder: later });
  });

  test('makes the service folder when it does not stand yet', async () => {
    const { root, folder } = await setUp();
    const serviceFolder = join(root, 'not-yet', 'service');
    await recordChoice(serviceFolder, folder);
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder });
  });

  test('leaves no draft beside the record', async () => {
    const { serviceFolder, folder } = await setUp();
    await recordChoice(serviceFolder, folder);
    expect(await readdir(serviceFolder)).toEqual([CHOICE_FILE]);
  });

  test('rejects a draft that does not read back, with the reason, before it is moved', async () => {
    const { serviceFolder, folder } = await setUp();
    await recordChoice(serviceFolder, folder);
    const recording = recordChoice(serviceFolder, 'data');
    await expect(recording).rejects.toThrow(
      `the draft of ${CHOICE_FILE} does not read back: ${NOT_A_FULL_PATH}`,
    );
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder });
    expect(await readdir(serviceFolder)).toEqual([CHOICE_FILE]);
  });

  test('rejects with the code of a move that fails, and leaves no draft', async () => {
    const { serviceFolder, folder } = await setUp();
    await mkdir(join(serviceFolder, CHOICE_FILE));
    const recording = recordChoice(serviceFolder, folder);
    await expect(recording).rejects.toMatchObject({ code: MOVE_OVER_FOLDER_CODE });
    expect(await readdir(serviceFolder)).toEqual([CHOICE_FILE]);
  });

  test('keeps a non-Latin folder byte for byte', async () => {
    const { root, serviceFolder } = await setUp();
    const folder = join(root, NON_LATIN_NAME);
    await recordChoice(serviceFolder, folder);
    const bytes = await readFile(join(serviceFolder, CHOICE_FILE));
    expect(bytes.equals(Buffer.from(recordText(folder), 'utf8'))).toBe(true);
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'named', folder });
  });
});

describe('readRecord', () => {
  test('tells none when nothing is recorded', async () => {
    const { serviceFolder } = await setUp();
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'none' });
  });

  test('tells none when the service folder does not stand', async () => {
    const { root } = await setUp();
    expect(await readRecord(join(root, 'not-yet'))).toEqual({ kind: 'none' });
  });

  test.each(UNREADABLE_RECORDS)('tells $name as unreadable, with the reason', async (row) => {
    const { serviceFolder } = await setUp();
    await writeRecord(serviceFolder, row.text);
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'unreadable', reason: row.reason });
  });

  test('tells a record it cannot read as unreadable, with the code', async () => {
    const { serviceFolder } = await setUp();
    await mkdir(join(serviceFolder, CHOICE_FILE));
    expect(await readRecord(serviceFolder)).toEqual({ kind: 'unreadable', reason: 'EISDIR' });
  });
});
