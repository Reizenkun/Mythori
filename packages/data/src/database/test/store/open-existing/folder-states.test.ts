import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connect, localPoolConfig } from '../../../store/connect.ts';
import { databasePlaces } from '../../../system/data-folder.ts';
import type { TestServer } from '../../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../../temporary-data-folder.ts';
import { startTestServer } from '../../test-server.ts';
import { END_LEFT_SERVER_LIMIT_MS, endLeftServer } from './folder-states.ts';

// The start second of a server that ended long before any process now running was made.
const OLD_SECOND = 1_000_000_000;

let other: TestServer;

beforeAll(async () => {
  other = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(() => other?.stop());
}, DATABASE_TEST_TIMEOUT_MS);

// Elsewhere an id is not given again soon, and the process's id alone is asked.
test.runIf(process.platform === 'win32')(
  'an end of a left server leaves alone another server that got its id',
  async () => {
    const dataFolder = await temporaryDataFolder();
    const { clusterFolder } = databasePlaces(dataFolder);
    const { processId, port } = other.server;
    const lockLines = [processId, clusterFolder, OLD_SECOND, port, '', '127.0.0.1', '', 'ready'];
    await mkdir(clusterFolder);
    await writeFile(join(clusterFolder, 'PG_VERSION'), '18\n');
    await writeFile(join(clusterFolder, 'postmaster.pid'), `${lockLines.join('\n')}\n`);
    await endLeftServer(dataFolder);
    expect(other.server.isRunning()).toBe(true);
    const pool = await connect(localPoolConfig(port, other.password), () => {});
    await pool.end();
  },
  END_LEFT_SERVER_LIMIT_MS + DATABASE_TEST_TIMEOUT_MS,
);
