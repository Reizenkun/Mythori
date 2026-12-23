import type { Pool, PoolClient, PoolConfig } from 'pg';
import pg from 'pg';
import { reasonOf } from '../../errors/index.ts';
import { DATABASE_USER } from '../system/cluster.ts';
import type { LogSink, TimedQuery } from '../types/database.ts';

export const DATABASE_NAME = 'postgres';
const APPLICATION_NAME = 'mythori';
const OWN_SESSION_OPTIONS = '-c client_encoding=UTF8';

/**
 * How long a caller waits for a free connection of the pool, and a new connection for its
 * opening.
 */
export const CONNECTION_WAIT_MS = 10_000;

/**
 * How long a read that takes a server no time may wait for its answer. A server that takes a
 * connection and then hangs would otherwise be waited for without end.
 */
export const QUICK_READ_LIMIT_MS = 30_000;

/** What pg's pool says when a caller's wait for a free connection ran out. */
const WAIT_RAN_OUT = 'timeout exceeded when trying to connect';

/** The callback of the pool's callback form of taking a connection. */
type Taken = Parameters<Pool['connect']>[0];

/** The connections being opened: pg's totalCount counts them beside the idle and taken ones. */
function openingCount(pool: Pool, taken: number): number {
  return pool.totalCount - pool.idleCount - taken;
}

/**
 * The error a caller's wait for a connection ended with. pg's words for a wait that ran out
 * become what the pool held at that moment; every other error stays as it came.
 */
function waitRanOut(pool: WaitNamingPool, error: Error): Error {
  if (error.message !== WAIT_RAN_OUT) {
    return error;
  }
  const taken = pool.takenCount;
  const idle = pool.idleCount;
  const opening = openingCount(pool, taken);
  const counts = `${taken} of ${pool.options.max} taken, ${idle} idle, ${opening} being opened`;
  const held = `${counts}, ${pool.waitingCount} more waiting`;
  const closing = pool.ending ? ', the pool is closing' : '';
  const wait = pool.options.connectionTimeoutMillis;
  return new Error(`no connection to the database came free in ${wait} ms: ${held}${closing}`, {
    cause: error,
  });
}

/** A pool whose caller, when its wait for a connection runs out, learns what the pool held. */
class WaitNamingPool extends pg.Pool {
  #taken = 0;

  constructor(config: PoolConfig) {
    super(config);
    this.on('acquire', () => {
      this.#taken += 1;
    });
    this.on('release', () => {
      this.#taken -= 1;
    });
  }

  /** The connections handed to callers and not given back. */
  get takenCount(): number {
    return this.#taken;
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: Taken): void;
  override connect(callback?: Taken): Promise<PoolClient> | undefined {
    if (callback === undefined) {
      return super.connect().catch((error: unknown) => {
        throw error instanceof Error ? waitRanOut(this, error) : error;
      });
    }
    super.connect((error, client, done) => {
      callback(error instanceof Error ? waitRanOut(this, error) : error, client, done);
    });
    return undefined;
  }
}

/** The connections the pool has handed out and not got back. Throws for a pool this part did not open. */
export function takenCountOf(pool: Pool): number {
  if (!(pool instanceof WaitNamingPool)) {
    throw new Error(
      'the pool keeps no count of its connections: the database part did not open it',
    );
  }
  return pool.takenCount;
}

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
export async function connect(
  config: PoolConfig,
  onLog: LogSink,
  answerLimitMs = QUICK_READ_LIMIT_MS,
): Promise<Pool> {
  const pool = new WaitNamingPool({
    ...config,
    // pg reads 0 and a value that is not a number as no limit at all.
    connectionTimeoutMillis: config.connectionTimeoutMillis || CONNECTION_WAIT_MS,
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
    const proof: TimedQuery = { text: 'select 1', query_timeout: answerLimitMs };
    await pool.query(proof);
  } catch (error) {
    await pool.end();
    throw new Error(`the database did not answer: ${reasonOf(error)}`, { cause: error });
  }
  return pool;
}

/** The error a pool's end ends with when its wait ran out: what kept the end at that moment. */
function endRanOut(pool: Pool, waitMs: number): Error {
  const taken = takenCountOf(pool);
  const opening = openingCount(pool, taken);
  const counts = `${taken} still taken, ${opening} being opened`;
  // pg counts a connection given back during the end nowhere, and ends the pool only when the
  // connection's own closing has finished.
  const isGivenBackClosing = taken === 0 && opening === 0;
  const closing = isGivenBackClosing ? '; a connection given back was still being closed' : '';
  return new Error(
    `the database's connections were not all closed in ${waitMs} ms: ${counts}${closing}`,
  );
}

/**
 * Ends the pool, waiting at most `waitMs` for what keeps a pool's end pending: a connection still
 * taken, one being opened, or one given back whose closing has not finished. Resolves when the
 * pool has ended. Rejects, when the wait ran out, with what kept it; the pool then stays closing
 * and pg's own end goes on. Every other rejection of pg's end stays as it came.
 */
export async function endPool(pool: Pool, waitMs: number): Promise<void> {
  // A pool this part did not open is refused before anything is ended.
  takenCountOf(pool);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ranOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(endRanOut(pool, waitMs));
    }, waitMs);
  });
  try {
    await Promise.race([pool.end(), ranOut]);
  } finally {
    clearTimeout(timer);
  }
}
