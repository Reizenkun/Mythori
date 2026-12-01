import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createPassword, databasePlaces, readPassword } from '../../tools/data-folder.ts';
import { removeTemporaryDataFolders, temporaryDataFolder } from '../temporary-data-folder.ts';

const PASSWORD_PATTERN = /^[0-9a-f]{48}$/;
const PERMISSION_BITS = 0o777;
const READABLE_BY_ALL_MODE = 0o644;
const OWNER_ONLY_MODE = 0o600;

afterEach(removeTemporaryDataFolders);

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

  // Windows keeps no such mode: there a file reads 666 before and after.
  test.runIf(process.platform !== 'win32')(
    'gives a password file that already exists the mode only its owner may read',
    async () => {
      const places = databasePlaces(await temporaryDataFolder());
      await writeFile(places.passwordFile, 'an older password');
      await chmod(places.passwordFile, READABLE_BY_ALL_MODE);
      await createPassword(places);
      const stats = await stat(places.passwordFile);
      expect(stats.mode & PERMISSION_BITS).toBe(OWNER_ONLY_MODE);
    },
  );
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
