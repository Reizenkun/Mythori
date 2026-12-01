import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createPassword, databasePlaces, readPassword } from '../../tools/data-folder.ts';
import { removeTemporaryDataFolders, temporaryDataFolder } from '../temporary-data-folder.ts';

const PASSWORD_PATTERN = /^[0-9a-f]{48}$/;
const PERMISSION_BITS = 0o777;
const READABLE_BY_ALL_MODE = 0o644;
const OWNER_ONLY_MODE = 0o600;
const OLDER_PASSWORD = 'an older password';
// Windows keeps no such mode: there a file reads 666 before and after.
const KEEPS_FILE_MODES = process.platform !== 'win32';

/** Runs when the tool is about to move a file into place: it may look around, or throw. */
type BeforeMove = (from: string, to: string) => Promise<void>;
const move = vi.hoisted(() => ({ before: null as BeforeMove | null }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: async (from: string, to: string): Promise<void> => {
      const before = move.before;
      if (before !== null) {
        await before(from, to);
      }
      await real.rename(from, to);
    },
  };
});

async function permissionBits(path: string): Promise<number> {
  const stats = await stat(path);
  return stats.mode & PERMISSION_BITS;
}

afterEach(async () => {
  move.before = null;
  await removeTemporaryDataFolders();
});

describe('databasePlaces', () => {
  test('puts the cluster, the unfinished cluster and the password under the data folder', () => {
    const dataFolder = join('some', 'data folder');
    expect(databasePlaces(dataFolder)).toEqual({
      clusterFolder: join(dataFolder, 'pg'),
      unfinishedClusterFolder: join(dataFolder, 'pg-new'),
      passwordFile: join(dataFolder, 'pg-password'),
    });
  });
});

describe('createPassword', () => {
  test('writes 48 lower-case hex characters that readPassword gives back', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    const password = await createPassword(places);
    expect(password).toMatch(PASSWORD_PATTERN);
    expect(await readFile(places.passwordFile, 'utf8')).toBe(password);
    expect(await readPassword(places)).toBe(password);
  });

  test('a second call writes another password over the first', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    const first = await createPassword(places);
    const second = await createPassword(places);
    expect(second).not.toBe(first);
    expect(await readFile(places.passwordFile, 'utf8')).toBe(second);
  });

  test('an older password file never holds the new password before it is replaced whole', async () => {
    const dataFolder = await temporaryDataFolder();
    const places = databasePlaces(dataFolder);
    await writeFile(places.passwordFile, OLDER_PASSWORD, 'utf8');
    await chmod(places.passwordFile, READABLE_BY_ALL_MODE);
    let moves = 0;
    let olderText = '';
    let draftMode = -1;
    move.before = async (from, to) => {
      moves += 1;
      olderText = await readFile(to, 'utf8');
      draftMode = await permissionBits(from);
    };
    const password = await createPassword(places);
    expect(moves).toBe(1);
    expect(olderText).toBe(OLDER_PASSWORD);
    if (KEEPS_FILE_MODES) {
      expect(draftMode).toBe(OWNER_ONLY_MODE);
      expect(await permissionBits(places.passwordFile)).toBe(OWNER_ONLY_MODE);
    }
    expect(await readFile(places.passwordFile, 'utf8')).toBe(password);
    expect(await readdir(dataFolder)).toEqual(['pg-password']);
  });

  test('a password that cannot be moved into place leaves the older file as it was and no draft', async () => {
    const dataFolder = await temporaryDataFolder();
    const places = databasePlaces(dataFolder);
    await writeFile(places.passwordFile, OLDER_PASSWORD, 'utf8');
    move.before = async () => {
      const error: NodeJS.ErrnoException = new Error('EPERM: operation not permitted');
      error.code = 'EPERM';
      throw error;
    };
    await expect(createPassword(places)).rejects.toThrow('EPERM');
    expect(await readFile(places.passwordFile, 'utf8')).toBe(OLDER_PASSWORD);
    expect(await readdir(dataFolder)).toEqual(['pg-password']);
  });
});

describe('readPassword', () => {
  test('rejects with the file path when there is no password file', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await expect(readPassword(places)).rejects.toThrow(places.passwordFile);
  });

  test('rejects naming the file when it holds only spaces and a line break', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await writeFile(places.passwordFile, '   \n');
    await expect(readPassword(places)).rejects.toThrow(places.passwordFile);
  });
});
