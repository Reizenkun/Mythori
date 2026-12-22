import { reasonText } from '@mythori/system/processes/index.ts';
import pg from 'pg';
import { DATABASE_NAME, localPoolConfig } from '../store/connect.ts';
import { createCluster, DATABASE_USER } from '../system/cluster.ts';
import { databasePlaces, readPassword } from '../system/data-folder.ts';
import { startServerOnFreePort, stopServer } from '../system/server.ts';
import { postgresPrograms } from '../tools/postgres-programs.ts';
import type { TestServer } from '../types/test-server.ts';
import { temporaryDataFolder } from './temporary-data-folder.ts';

// How much of the server's output a failed stop shows, from its end.
const LOG_TAIL_CHARS = 4_000;

let databases = 0;

/**
 * The error of a stop that failed, with what the server printed last; the stop's error is its
 * cause.
 */
export function failedStop(error: unknown, tail: string): Error {
  const printed =
    tail === '' ? 'the server printed nothing' : `what the server printed last:\n${tail}`;
  return new Error(`${reasonText(error)}; ${printed}`, { cause: error });
}

export async function startTestServer(): Promise<TestServer> {
  const programs = await postgresPrograms();
  const places = databasePlaces(await temporaryDataFolder());
  await createCluster(programs, places);
  const password = await readPassword(places);
  let tail = '';
  const onLog = (text: string): void => {
    tail = (tail + text).slice(-LOG_TAIL_CHARS);
  };
  const server = await startServerOnFreePort({
    programs,
    clusterFolder: places.clusterFolder,
    onLog,
  });
  const connectionString = (database = DATABASE_NAME): string => {
    const secret = encodeURIComponent(password);
    return `postgres://${DATABASE_USER}:${secret}@127.0.0.1:${server.port}/${database}`;
  };
  const newDatabase = async (): Promise<string> => {
    databases += 1;
    const name = `t${databases}`;
    const client = new pg.Client(localPoolConfig(server.port, password));
    await client.connect();
    try {
      await client.query(`create database ${name}`);
    } finally {
      await client.end();
    }
    return connectionString(name);
  };
  const stop = async (): Promise<void> => {
    try {
      await stopServer(programs, server);
    } catch (error) {
      throw failedStop(error, tail);
    }
  };
  return { programs, server, password, connectionString, newDatabase, stop };
}
