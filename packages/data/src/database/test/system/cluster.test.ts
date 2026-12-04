import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createCluster, hasCluster } from '../../system/cluster.ts';
import { databasePlaces } from '../../system/data-folder.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';
import type { PostgresPrograms } from '../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';

const PASSWORD_LENGTH = 48;
const LAST_ASCII_CODE = 0x7f;
const PERMISSION_BITS = 0o777;
const LEFTOVER_TEXT = 'left by a killed process';

function hasLetterOutsideAscii(text: string): boolean {
  for (const letter of text) {
    const code = letter.codePointAt(0) ?? 0;
    if (code > LAST_ASCII_CODE) {
      return true;
    }
  }
  return false;
}

let programs: PostgresPrograms;

beforeAll(async () => {
  programs = await postgresPrograms();
});

afterEach(removeTemporaryDataFolders);

describe('createCluster', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('creates the cluster in a folder with a non-Latin name', async () => {
    const dataFolder = await temporaryDataFolder();
    expect(hasLetterOutsideAscii(basename(dataFolder))).toBe(true);
    const places = databasePlaces(dataFolder);
    expect(await hasCluster(places)).toBe(false);
    await createCluster(programs, places);
    expect(await hasCluster(places)).toBe(true);
    expect(existsSync(join(places.clusterFolder, 'PG_VERSION'))).toBe(true);
    expect(existsSync(places.unfinishedClusterFolder)).toBe(false);
    expect(await readFile(places.passwordFile, 'utf8')).toHaveLength(PASSWORD_LENGTH);
  });

  test('replaces a leftover unfinished cluster holding a stray file', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await mkdir(places.unfinishedClusterFolder);
    await writeFile(join(places.unfinishedClusterFolder, 'stray'), 'left by a killed process');
    await createCluster(programs, places);
    expect(existsSync(join(places.clusterFolder, 'PG_VERSION'))).toBe(true);
    expect(existsSync(places.unfinishedClusterFolder)).toBe(false);
  });

  test('a leftover password draft in the unfinished cluster folder is not taken for the password', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await mkdir(places.unfinishedClusterFolder);
    const leftover = join(places.unfinishedClusterFolder, 'pg-password');
    await writeFile(leftover, LEFTOVER_TEXT);
    await createCluster(programs, places);
    const password = await readFile(places.passwordFile, 'utf8');
    expect(password).not.toBe(LEFTOVER_TEXT);
    expect(password).toHaveLength(PASSWORD_LENGTH);
  });

  test.runIf(process.platform !== 'win32')(
    'gives the cluster folder 700 and the password file 600',
    async () => {
      const places = databasePlaces(await temporaryDataFolder());
      await createCluster(programs, places);
      expect((await stat(places.clusterFolder)).mode & PERMISSION_BITS).toBe(0o700);
      expect((await stat(places.passwordFile)).mode & PERMISSION_BITS).toBe(0o600);
    },
  );

  test('refuses a folder that already has a cluster, and leaves its password alone', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await createCluster(programs, places);
    const password = await readFile(places.passwordFile, 'utf8');
    await expect(createCluster(programs, places)).rejects.toThrow(places.clusterFolder);
    expect(await readFile(places.passwordFile, 'utf8')).toBe(password);
    expect(existsSync(places.unfinishedClusterFolder)).toBe(false);
  });

  test('refuses a folder whose cluster folder exists empty, and writes nothing', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    await mkdir(places.clusterFolder);
    await expect(createCluster(programs, places)).rejects.toThrow(places.clusterFolder);
    expect(existsSync(places.passwordFile)).toBe(false);
    expect(existsSync(places.unfinishedClusterFolder)).toBe(false);
  });

  test('rejects with the exit code when initdb fails, and leaves no cluster', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    const failing = { ...programs, initdb: process.execPath };
    await expect(createCluster(failing, places)).rejects.toThrow('exited with code');
    expect(existsSync(places.clusterFolder)).toBe(false);
    expect(await hasCluster(places)).toBe(false);
  });

  test('rejects with not found when initdb does not exist, and leaves no cluster', async () => {
    const places = databasePlaces(await temporaryDataFolder());
    const missing = { ...programs, initdb: 'mythori-no-such-initdb' };
    const creation = createCluster(missing, places);
    await expect(creation).rejects.toThrow('could not start');
    await expect(creation).rejects.toThrow('not found');
    expect(existsSync(places.clusterFolder)).toBe(false);
  });
});
