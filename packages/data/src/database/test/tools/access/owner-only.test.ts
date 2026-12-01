import { chmod, mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  isOwnerOnlyDescriptor,
  makeOwnerOnly,
  readAccessDescriptor,
} from '../../../tools/access/owner-only.ts';
import { runProgram } from '../../../tools/run-program.ts';
import { removeTemporaryDataFolders, temporaryDataFolder } from '../../temporary-data-folder.ts';

const IS_WINDOWS = process.platform === 'win32';
// How an access list names the Users group: an entry for it lets every user of the machine in.
const USERS_ENTRY = ';BU)';
const USERS_SID = '*S-1-5-32-545';
const AUTHENTICATED_USERS_SID = '*S-1-5-11';
const PERMISSION_BITS = 0o777;
const HOSTILE_ENTRIES = 100_000;
const HOSTILE_CHARS = 1_000_000;

const OWNER_SID = 'S-1-5-21-1004336348-1177238915-682003330-1001';
const CLOSED_FILE = 'D:PAI(A;;FA;;;SY)(A;;FA;;;OW)';

async function icacls(args: string[]): Promise<void> {
  const icaclsProgram = join(process.env.SystemRoot ?? '', 'System32', 'icacls.exe');
  await runProgram(icaclsProgram, args);
}

/** A data folder on which every user of the machine may read, as a careless one would be. */
async function folderReadableByUsers(): Promise<string> {
  const folder = await temporaryDataFolder();
  await icacls([folder, '/grant', `${USERS_SID}:(OI)(CI)RX`]);
  return folder;
}

afterEach(removeTemporaryDataFolders);

describe('isOwnerOnlyDescriptor', () => {
  test.each<[string, boolean, string]>([
    ['a closed folder', true, 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;OW)'],
    ['a closed file', true, CLOSED_FILE],
    ['closed without the auto-inherit flag', true, 'D:P(A;;FA;;;SY)(A;;FA;;;OW)'],
    ['closed, trustees as SIDs', true, 'D:PAI(A;;FA;;;S-1-5-18)(A;;FA;;;S-1-3-4)'],
    ['closed, rights as a number', true, 'D:PAI(A;;0x1f01ff;;;SY)(A;;0x1f01ff;;;OW)'],
    ['closed, an integrity label after it', true, `${CLOSED_FILE}S:AI(ML;;NW;;;LW)`],
    [
      'a fresh file in a folder that grants Users',
      false,
      `D:AI(A;ID;0x1200a9;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${OWNER_SID})`,
    ],
    ['inside a closed folder, not closed itself', false, 'D:AI(A;ID;FA;;;SY)(A;ID;FA;;;OW)'],
    ['cut off, Users granted', false, `${CLOSED_FILE}(A;;0x1200a9;;;BU)`],
    ['cut off, Administrators granted', false, `${CLOSED_FILE}(A;;FA;;;BA)`],
    ['cut off, the user named by their own SID', false, `${CLOSED_FILE}(A;;FA;;;${OWNER_SID})`],
    ['cut off, Everyone granted', false, `${CLOSED_FILE}(A;;FA;;;WD)`],
    ['a deny entry', false, 'D:PAI(D;;FA;;;BU)(A;;FA;;;SY)(A;;FA;;;OW)'],
    ['an inherited entry beside ours', false, `${CLOSED_FILE}(A;ID;FA;;;SY)`],
    ['a conditional entry', false, 'D:PAI(A;;FA;;;SY)(XA;;FA;;;OW;(@User.Project=="x"))'],
    [
      'an object entry',
      false,
      'D:PAI(A;;FA;;;SY)(OA;;FA;bf967aba-0de6-11d0-a285-00aa003049e2;;OW)',
    ],
    ['cut off with no entries', false, 'D:P'],
    ['no access control at all', false, 'D:NO_ACCESS_CONTROL'],
    ['inheriting, with no entries', false, 'D:AI'],
    ['only an owner part', false, `O:${OWNER_SID}`],
    ['empty text', false, ''],
    ['an entry with five fields', false, 'D:PAI(A;;FA;;SY)(A;;FA;;;OW)'],
    ['an unclosed entry', false, 'D:PAI(A;;FA;;;SY)(A;;FA;;;OW'],
  ])('%s: owner-only is %s', (_name, expected, descriptor) => {
    expect(isOwnerOnlyDescriptor(descriptor)).toBe(expected);
  });

  test.each<[string, boolean, string]>([
    ['100,000 entries of our own', true, `D:PAI${'(A;;FA;;;SY)'.repeat(HOSTILE_ENTRIES)}`],
    ['a megabyte of brackets', false, `D:P${')('.repeat(HOSTILE_CHARS / 2)}`],
    ['a megabyte of semicolons', false, `D:P(${';'.repeat(HOSTILE_CHARS)})`],
    ['a megabyte of audit marks', false, `D:P${'S:'.repeat(HOSTILE_CHARS / 2)}`],
  ])('reads %s in time: owner-only is %s', (_name, expected, descriptor) => {
    expect(isOwnerOnlyDescriptor(descriptor)).toBe(expected);
  });
});

describe.runIf(IS_WINDOWS)('makeOwnerOnly on Windows', () => {
  test('closes a folder and a file that every user could read', async () => {
    const outer = await folderReadableByUsers();
    const folder = join(outer, 'folder');
    const file = join(outer, 'file');
    await mkdir(folder);
    await writeFile(file, 'secret');
    expect(await readAccessDescriptor(folder)).toContain(USERS_ENTRY);
    expect(await readAccessDescriptor(file)).toContain(USERS_ENTRY);

    await makeOwnerOnly(folder);
    await makeOwnerOnly(file);
    for (const path of [folder, file]) {
      const descriptor = await readAccessDescriptor(path);
      expect(descriptor).not.toContain(USERS_ENTRY);
      expect(isOwnerOnlyDescriptor(descriptor)).toBe(true);
    }
  });

  test('a file created inside a closed folder is closed from its first moment', async () => {
    const folder = join(await folderReadableByUsers(), 'folder');
    await mkdir(folder);
    await makeOwnerOnly(folder);
    const file = join(folder, 'file');
    await writeFile(file, 'secret');
    expect(await readAccessDescriptor(file)).not.toContain(USERS_ENTRY);
  });

  test('a closed file moved out keeps its rights when the outer folder changes', async () => {
    const outer = await folderReadableByUsers();
    const folder = join(outer, 'folder');
    await mkdir(folder);
    await makeOwnerOnly(folder);
    const inside = join(folder, 'file');
    await writeFile(inside, 'secret');
    await makeOwnerOnly(inside);
    const moved = join(outer, 'file');
    await rename(inside, moved);
    const before = await readAccessDescriptor(moved);
    await icacls([outer, '/grant', `${AUTHENTICATED_USERS_SID}:(OI)(CI)RX`]);
    const after = await readAccessDescriptor(moved);
    expect(after).toBe(before);
    expect(after).not.toContain(USERS_ENTRY);
  });

  test('rejects naming the file when a grant of its own is left after closing', async () => {
    const file = join(await folderReadableByUsers(), 'file');
    await writeFile(file, 'secret');
    await icacls([file, '/grant', `${USERS_SID}:R`]);
    await expect(makeOwnerOnly(file)).rejects.toThrow(file);
  });
});

describe.runIf(!IS_WINDOWS)('makeOwnerOnly elsewhere', () => {
  test('closes a folder to 700 and a file to 600', async () => {
    const outer = await temporaryDataFolder();
    const folder = join(outer, 'folder');
    const file = join(outer, 'file');
    await mkdir(folder);
    await chmod(folder, 0o755);
    await writeFile(file, 'secret');
    await chmod(file, 0o644);

    await makeOwnerOnly(folder);
    await makeOwnerOnly(file);
    expect((await stat(folder)).mode & PERMISSION_BITS).toBe(0o700);
    expect((await stat(file)).mode & PERMISSION_BITS).toBe(0o600);
  });
});
