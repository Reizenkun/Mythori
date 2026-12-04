import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeFolder, removeMade, tryWrite } from '../../system/folder-write.ts';
import { DENIED_CAUSE, IS_ROOT, ROOT_SKIP_NOTE, whileDenied } from '../denied-folder.ts';
import { removeTemporaryFolders, temporaryFolder } from '../temporary-folder.ts';

const IS_WINDOWS = process.platform === 'win32';

afterEach(removeTemporaryFolders);

async function stands(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

describe('makeFolder', () => {
  test('makes the folders that do not stand and tells the first one, as the folder is written', async () => {
    const root = await temporaryFolder();
    const folder = join(root, 'a', 'b');
    expect(await makeFolder(folder)).toEqual({ ok: true, firstMade: join(root, 'a') });
    expect(await stands(folder)).toBe(true);
  });

  // Windows tells names apart without their letter case: the folder may be written in another.
  test.runIf(IS_WINDOWS)(
    'tells the first folder in the letter case the folder is written in',
    async () => {
      const root = (await temporaryFolder()).toUpperCase();
      const folder = join(root, 'a', 'b');
      expect(await makeFolder(folder)).toEqual({ ok: true, firstMade: join(root, 'a') });
    },
  );

  test('tells no first folder when the folder stands', async () => {
    const root = await temporaryFolder();
    expect(await makeFolder(root)).toEqual({ ok: true, firstMade: null });
  });

  test('fails on a file where the folder should be', async () => {
    const root = await temporaryFolder();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await makeFolder(file)).toEqual({ ok: false, cause: 'EEXIST' });
  });

  test('fails on a file on the way', async () => {
    const root = await temporaryFolder();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await makeFolder(join(file, 'sub'))).toEqual({ ok: false, cause: 'ENOTDIR' });
  });
});

describe('tryWrite', () => {
  test('makes a file in the folder and leaves nothing', async () => {
    const root = await temporaryFolder();
    expect(await tryWrite(root)).toEqual({ ok: true });
    expect(await readdir(root)).toEqual([]);
  });

  test('fails where no file can be made, and leaves nothing', async (ctx) => {
    ctx.skip(IS_ROOT, ROOT_SKIP_NOTE);
    const root = await temporaryFolder();
    const written = await whileDenied(root, () => tryWrite(root));
    expect(written).toEqual({ ok: false, cause: DENIED_CAUSE });
    expect(await readdir(root)).toEqual([]);
  });

  test('fails in a folder that does not stand', async () => {
    const root = await temporaryFolder();
    expect(await tryWrite(join(root, 'none'))).toEqual({ ok: false, cause: 'ENOENT' });
  });
});

describe('removeMade', () => {
  test('removes the folders made, the deepest first, and keeps the one that stood', async () => {
    const root = await temporaryFolder();
    const folder = join(root, 'a', 'b', 'c');
    await mkdir(folder, { recursive: true });
    await removeMade(folder, join(root, 'a'));
    expect(await stands(root)).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });

  test('removes the folder alone when it is the first one made', async () => {
    const root = await temporaryFolder();
    const folder = join(root, 'a');
    await mkdir(folder);
    await removeMade(folder, folder);
    expect(await readdir(root)).toEqual([]);
  });

  test('stops at the first folder that does not go and keeps it and those above it', async () => {
    const root = await temporaryFolder();
    const folder = join(root, 'a', 'b');
    await mkdir(folder, { recursive: true });
    await writeFile(join(root, 'a', 'kept.txt'), 'x');
    await removeMade(folder, join(root, 'a'));
    expect(await readdir(join(root, 'a'))).toEqual(['kept.txt']);
  });
});
