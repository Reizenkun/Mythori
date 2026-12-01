import pg from 'pg';
import { DATABASE_NAME, localPoolConfig } from '../store/connect.ts';
import { createCluster, DATABASE_USER } from '../tools/cluster.ts';
import { databasePlaces, readPassword } from '../tools/data-folder.ts';
import { postgresPrograms } from '../tools/postgres-programs.ts';
import { startServerOnFreePort, stopServer } from '../tools/server.ts';
import type { PostgresPrograms, RunningServer } from '../types/database.ts';
import { temporaryDataFolder } from './temporary-data-folder.ts';

/** A PostgreSQL server of its own for a test file, in a temporary data folder. */
interface TestServer {
  programs: PostgresPrograms;
  server: RunningServer;
  password: string;
  /** The connection string of one of the server's databases, the default one when none is named. */
  connectionString(database?: string): string;
  /** Creates a new empty database and returns its connection string. */
  newDatabase(): Promise<string>;
  stop(): Promise<void>;
}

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
