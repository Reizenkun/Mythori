import { existsSync } from 'node:fs';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createCluster, hasCluster, renameWhenFree } from '../../tools/cluster.ts';
import { databasePlaces } from '../../tools/data-folder.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';
import type { PostgresPrograms } from '../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';

const PASSWORD_LENGTH = 48;
const LAST_ASCII_CODE = 0x7f;
// How long the test keeps a file inside the folder open, as a virus scanner would.
const FILE_HELD_MS = 300;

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

describe('renameWhenFree', () => {
  test('renames a folder once a file held open inside it is closed', async () => {
    const dataFolder = await temporaryDataFolder();
    const from = join(dataFolder, 'from');
    const to = join(dataFolder, 'to');
    await mkdir(from);
    const handle = await open(join(from, 'held'), 'w');
    const closing = delay(FILE_HELD_MS).then(() => handle.close());
    try {
      await renameWhenFree(from, to);
    } finally {
      await closing;
    }
    expect(existsSync(join(to, 'held'))).toBe(true);
    expect(existsSync(from)).toBe(false);
  });
});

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
