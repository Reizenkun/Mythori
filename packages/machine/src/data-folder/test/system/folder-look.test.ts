import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, type TestContext, test } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { existingAncestor, lookAtFolder } from '../../system/folder-look.ts';
import { missingDriveRoot } from '../missing-drive.ts';

const IS_WINDOWS = process.platform === 'win32';

afterEach(removeTemporaryFolders);

// Junctions on Windows, which needs no right of its own to make them; symbolic links elsewhere.
async function linkTo(target: string, link: string): Promise<void> {
  await symlink(target, link, 'junction');
}

describe('lookAtFolder', () => {
  test('finds a folder that stands', async () => {
    const root = await temporaryFolder();
    expect(await lookAtFolder(root)).toEqual({ kind: 'folder' });
  });

  test('tells nothing at the path as absent', async () => {
    const root = await temporaryFolder();
    expect(await lookAtFolder(join(root, 'gone'))).toEqual({ kind: 'absent' });
  });

  test('tells a file at the path as absent', async () => {
    const root = await temporaryFolder();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await lookAtFolder(file)).toEqual({ kind: 'absent' });
  });

  test('tells a path under a file as absent', async () => {
    const root = await temporaryFolder();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    expect(await lookAtFolder(join(file, 'sub'))).toEqual({ kind: 'absent' });
  });

  test('tells a link to nothing as absent', async () => {
    const root = await temporaryFolder();
    const link = join(root, 'link');
    await linkTo(join(root, 'gone'), link);
    expect(await lookAtFolder(link)).toEqual({ kind: 'absent' });
  });

  test('tells two links that lead to each other as unread, keeping the code', async () => {
    const root = await temporaryFolder();
    const first = join(root, 'first');
    const second = join(root, 'second');
    await linkTo(second, first);
    await linkTo(first, second);
    expect(await lookAtFolder(first)).toEqual({ kind: 'unread', cause: 'ELOOP' });
  });
});

describe('existingAncestor', () => {
  test('finds a standing folder itself', async () => {
    const root = await temporaryFolder();
    const real = await realpath(root);
    expect(await existingAncestor(root)).toEqual({ kind: 'found', real, rest: [], isFolder: true });
  });

  test('walks up to the deepest folder that stands, with the names below it', async () => {
    const root = await temporaryFolder();
    const real = await realpath(root);
    const ancestor = await existingAncestor(join(root, 'a', 'b', 'c'));
    expect(ancestor).toEqual({ kind: 'found', real, rest: ['a', 'b', 'c'], isFolder: true });
  });

  test('stops at a file on the way and tells it is no folder', async () => {
    const root = await temporaryFolder();
    const file = join(root, 'file.txt');
    await writeFile(file, 'x');
    const real = await realpath(file);
    const ancestor = await existingAncestor(join(file, 'sub', 'x'));
    expect(ancestor).toEqual({ kind: 'found', real, rest: ['sub', 'x'], isFolder: false });
  });

  test('tells a folder behind a link by the real path of the link', async () => {
    const root = await temporaryFolder();
    const target = join(root, 'target');
    await mkdir(target);
    const link = join(root, 'link');
    await symlink(target, link, 'junction');
    const real = await realpath(target);
    const ancestor = await existingAncestor(join(link, 'x'));
    expect(ancestor).toEqual({ kind: 'found', real, rest: ['x'], isFolder: true });
  });

  test('tells a link that leads to itself as unread, with its cause', async () => {
    const root = await temporaryFolder();
    const loop = join(root, 'loop');
    await symlink(loop, loop, 'junction');
    expect(await existingAncestor(join(loop, 'x'))).toEqual({ kind: 'unread', cause: 'ELOOP' });
  });

  // Elsewhere every path has the root '/' above it, which always stands.
  test.runIf(IS_WINDOWS)(
    'finds nothing on a drive that does not exist',
    async (ctx: TestContext) => {
      const root = await missingDriveRoot();
      if (root === null) {
        ctx.skip('every drive letter names a drive here');
      }
      expect(await existingAncestor(join(root, 'a', 'b'))).toEqual({ kind: 'none' });
    },
  );
});
