import pg from 'pg';
import { DATABASE_NAME, localPoolConfig } from '../store/connect.ts';
import { createCluster, DATABASE_USER } from '../system/cluster.ts';
import { databasePlaces, readPassword } from '../system/data-folder.ts';
import { startServerOnFreePort, stopServer } from '../system/server.ts';
import { postgresPrograms } from '../tools/postgres-programs.ts';
import type { TestServer } from '../types/test-server.ts';
import { temporaryDataFolder } from './temporary-data-folder.ts';

let databases = 0;

export async function startTestServer(): Promise<TestServer> {
  const programs = await postgresPrograms();
  const places = databasePlaces(await temporaryDataFolder());
  await createCluster(programs, places);
  const password = await readPassword(places);
  const onLog = (): void => {};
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
  const stop = (): Promise<void> => stopServer(programs, server);
  return { programs, server, password, connectionString, newDatabase, stop };
}
