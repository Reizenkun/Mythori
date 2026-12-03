import type { Pool, PoolConfig } from 'pg';
import pg from 'pg';
import { reasonOf } from '../../errors/index.ts';
import { DATABASE_USER } from '../tools/cluster.ts';
import type { LogSink } from '../types/database.ts';

export const DATABASE_NAME = 'postgres';
const APPLICATION_NAME = 'mythori';
const OWN_SESSION_OPTIONS = '-c client_encoding=UTF8';

/**
 * How long a caller waits for a free connection of the pool, and a new connection for its
 * opening.
 */
export const CONNECTION_WAIT_MS = 10_000;

/**
 * The connection to the local database. pg takes a key over its PG* variable of the environment
 * only when the key is neither missing nor empty nor false (ssl: when it is not missing), so each
 * key here holds such a value: measured, PGSSLMODE=require breaks the connection unless ssl is
 * given, PGSSLNEGOTIATION=direct unless sslnegotiation is, and PGOPTIONS reaches the session
 * unless options is. pg still reads PGBINARY and PGREPLICATION, for keys this connection leaves
 * out.
 *
 * The driver itself always asks for UTF-8 in its startup message, so no key is needed for the
 * encoding and PGCLIENT_ENCODING changes nothing. The options' only work is to stand where pg
 * would otherwise take PGOPTIONS; their text repeats what the driver already asks for.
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
    application_name: APPLICATION_NAME,
    options: OWN_SESSION_OPTIONS,
  };
}

/** A pool of connections to a PostgreSQL server, proven to answer before it is returned. */
export async function connect(config: PoolConfig, onLog: LogSink): Promise<Pool> {
  const pool = new pg.Pool({
    ...config,
    connectionTimeoutMillis: config.connectionTimeoutMillis ?? CONNECTION_WAIT_MS,
  });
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
