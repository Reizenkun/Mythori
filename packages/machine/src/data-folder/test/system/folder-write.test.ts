import { type FileHandle, mkdir, open, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { makeFolder, removeMade, tryWrite } from '../../system/folder-write.ts';
import { DENIED_CAUSE, IS_ROOT, ROOT_SKIP_NOTE, whileDenied } from '../denied-folder.ts';

const IS_WINDOWS = process.platform === 'win32';

afterEach(removeTemporaryFolders);
afterEach(() => {
  vi.restoreAllMocks();
});

async function stands(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

// Every file handle of Node shares one prototype: a spy on it sees the write of any handle.
async function spyOnHandleWrite() {
  const probe = join(await temporaryFolder(), 'probe');
  const handle = await open(probe, 'w');
  await handle.close();
  await unlink(probe);
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  return vi.spyOn(prototype, 'writeFile');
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
    const write = await spyOnHandleWrite();
    const root = await temporaryFolder();
    expect(await tryWrite(root)).toEqual({ ok: true });
    expect(await readdir(root)).toEqual([]);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]?.[0]).toEqual(expect.stringMatching(/./));
  });

  test('fails when the test makes the write of data fail, and leaves nothing', async () => {
    const noSpace = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    (await spyOnHandleWrite()).mockRejectedValueOnce(noSpace);
    const root = await temporaryFolder();
    expect(await tryWrite(root)).toEqual({ ok: false, cause: 'ENOSPC' });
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
