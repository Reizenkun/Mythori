import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import type { Database } from '../types/database.ts';

/** The pool the database was opened over; drizzle keeps it as $client, which the type leaves out. */
function poolOf(db: Database): Pool {
  const client = '$client' in db ? db.$client : undefined;
  if (!(client instanceof pg.Pool)) {
    throw new Error('the database was not opened over a pool, so it has no connection to give');
  }
  return client;
}

/**
 * A connection out of the database's pool for one holder alone, until released. Rejects when the
 * database was not opened over a pool; a wait for a free connection ends by the pool's own limit,
 * with the pool's reason.
 */
export async function ownConnection(db: Database): Promise<PoolClient> {
  return poolOf(db).connect();
}
