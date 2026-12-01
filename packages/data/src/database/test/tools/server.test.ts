import { createServer, type Server } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createCluster } from '../../tools/cluster.ts';
import { databasePlaces } from '../../tools/data-folder.ts';
import { findFreePort } from '../../tools/free-port.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';
import {
  isReady,
  parsePostmasterFile,
  readPostmasterFile,
  startServer,
  stopServer,
} from '../../tools/server.ts';
import type { PostgresPrograms, RunningServer } from '../../types/database.ts';
import { isProcessAlive, killTree } from '../kill-tree.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';

let programs: PostgresPrograms;
let clusterFolder: string;
const startedServers: RunningServer[] = [];

async function start(port: number, logs: string[] = []): Promise<RunningServer> {
  const server = await startServer({
    programs,
    clusterFolder,
    port,
    onLog: (text) => {
      logs.push(text);
    },
  });
  startedServers.push(server);
  return server;
}

function holdPort(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.on('error', reject);
    listener.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      resolve(listener);
    });
  });
}

beforeAll(async () => {
  programs = await postgresPrograms();
  const places = databasePlaces(await temporaryDataFolder());
  await createCluster(programs, places);
  clusterFolder = places.clusterFolder;
}, DATABASE_TEST_TIMEOUT_MS);

afterEach(async () => {
  for (const server of startedServers) {
    if (server.isRunning()) {
      await stopServer(programs, server);
    }
  }
  startedServers.length = 0;
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(removeTemporaryDataFolders, DATABASE_TEST_TIMEOUT_MS);

describe('startServer and stopServer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('start, then stop', async () => {
    const logs: string[] = [];
    const server = await start(await findFreePort(), logs);
    expect(server.isRunning()).toBe(true);
    expect(isProcessAlive(server.processId)).toBe(true);
    expect(await readPostmasterFile(clusterFolder)).toEqual({
      processId: server.processId,
      status: 'ready',
    });
    expect(logs.join('')).not.toBe('');

    await stopServer(programs, server);
    expect(server.isRunning()).toBe(false);
    expect(isProcessAlive(server.processId)).toBe(false);
    expect(await readPostmasterFile(clusterFolder)).toBeNull();
    await expect(server.exited).resolves.toBeUndefined();
  });

  test('a second server on the same folder fails while the first runs', async () => {
    const first = await start(await findFreePort());
    const second = start(await findFreePort());
    await expect(second).rejects.toThrow('postmaster.pid');
    await expect(second).rejects.toThrow('before it was ready');
    expect(isProcessAlive(first.processId)).toBe(true);
  });

  test('a port held by a listening socket fails, and a free port then works', async () => {
    const port = await findFreePort();
    const holder = await holdPort(port);
    try {
      await expect(start(port)).rejects.toThrow('127.0.0.1');
    } finally {
      holder.close();
    }
    const server = await start(await findFreePort());
    expect(server.isRunning()).toBe(true);
  });

  test('a postgres program that does not exist fails with not found', async () => {
    const missing = { ...programs, postgres: 'mythori-no-such-postgres' };
    const startup = startServer({ programs: missing, clusterFolder, port: 0, onLog: () => {} });
    await expect(startup).rejects.toThrow('could not start');
    await expect(startup).rejects.toThrow('not found');
  });

  test('a killed server cannot be stopped, and a new start does not take its file for ready', async () => {
    const killed = await start(await findFreePort());
    await killTree(killed.processId);
    await expect(killed.exited).resolves.toBeUndefined();
    await expect(stopServer(programs, killed)).rejects.toThrow('had already exited');

    const restarted = await start(await findFreePort());
    const file = await readPostmasterFile(clusterFolder);
    expect(file?.processId).toBe(restarted.processId);
    expect(restarted.processId).not.toBe(killed.processId);
  });
});

function postmasterText(firstLine: string, status: string | null, lineEnd = '\n'): string {
  const lines = [firstLine, '/data', '1700000000', '5432', '', '127.0.0.1', '  1234  5678'];
  if (status !== null) {
    lines.push(status);
  }
  return lines.map((line) => `${line}${lineEnd}`).join('');
}

describe('parsePostmasterFile and isReady', () => {
  test.each<[string, string | null, boolean]>([
    ['no file', null, false],
    ['empty text', '', false],
    ['one line', '123', false],
    ['seven lines', postmasterText('123', null), false],
    ['eight lines, starting', postmasterText('123', 'starting'), false],
    ['ready padded with three spaces', postmasterText('123', 'ready   '), true],
    ['the same with CRLF line ends', postmasterText('123', 'ready   ', '\r\n'), true],
    ['stopping', postmasterText('123', 'stopping'), false],
    ['standby padded with one space', postmasterText('123', 'standby '), false],
    ['another process, 999', postmasterText('999', 'ready'), false],
    ['another process, 1234', postmasterText('1234', 'ready'), false],
    ['the process id between spaces', postmasterText(' 123 ', 'ready'), true],
    ['a negative process id', postmasterText('-123', 'ready'), false],
    ['a process id that is not a number', postmasterText('abc', 'ready'), false],
  ])('%s: ready is %s', (_name, text, expected) => {
    const file = text === null ? null : parsePostmasterFile(text);
    expect(isReady(file, 123)).toBe(expected);
  });
});
