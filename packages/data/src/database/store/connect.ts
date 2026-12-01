import type { Pool, PoolConfig } from 'pg';
import pg from 'pg';
import { DATABASE_USER } from '../tools/cluster.ts';
import type { LogSink } from '../types/database.ts';

export const DATABASE_NAME = 'postgres';
const CLIENT_ENCODING = 'UTF8';
const APPLICATION_NAME = 'mythori';

/**
 * The connection to the local database. pg takes a key over its PG* variable of the environment
 * only when the key is neither missing nor empty nor false (ssl: when it is not missing), so each
 * key here holds such a value: measured, PGSSLMODE=require breaks the connection unless ssl is
 * given, PGSSLNEGOTIATION=direct unless sslnegotiation is, and PGOPTIONS reaches the session
 * unless options is. pg still reads PGCONNECT_TIMEOUT, PGBINARY and PGREPLICATION, for keys this
 * connection leaves out.
 */
export function localPoolConfig(port: number, password: string): PoolConfig {
  return {
    host: '127.0.0.1',
    port,
    user: DATABASE_USER,
    password,
    database: DATABASE_NAME,
    ssl: false,
    sslnegotiation: 'postgres',
    client_encoding: CLIENT_ENCODING,
    application_name: APPLICATION_NAME,
    options: `-c client_encoding=${CLIENT_ENCODING}`,
  };
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  // A name with several addresses, such as localhost, fails as an AggregateError whose own
  // message is empty: its reasons are inside.
  const hasInnerReasons = error.message === '' && error instanceof AggregateError;
  if (hasInnerReasons) {
    return error.errors.map((inner) => reasonOf(inner)).join('; ');
  }
  return error.message;
}

/** A pool of connections to a PostgreSQL server, proven to answer before it is returned. */
export async function connect(config: PoolConfig, onLog: LogSink): Promise<Pool> {
  const pool = new pg.Pool(config);
  const lost = (error: Error): void => {
    onLog(`the database connection was lost: ${error.message}\n`);
  };
  // Measured: a client taken with pool.connect() that loses its connection raises an uncaught
  // exception unless the client itself listens.
  pool.on('connect', (client) => {
    client.on('error', lost);
  });
  pool.on('error', () => {
    // The client's own listener has already said it.
  });
  try {
    await pool.query('select 1');
  } catch (error) {
    await pool.end();
    throw new Error(`the database did not answer: ${reasonOf(error)}`, { cause: error });
  }
  return pool;
}
