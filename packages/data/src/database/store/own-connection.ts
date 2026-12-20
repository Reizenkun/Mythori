import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import type { Database } from '../types/database.ts';
import { takenCountOf } from './connect.ts';

/** The pool the database was opened over; drizzle keeps it as $client, which the type leaves out. */
function poolOf(db: Database): Pool {
  const client = '$client' in db ? db.$client : undefined;
  if (!(client instanceof pg.Pool)) {
    throw new Error('the database was not opened over a pool of connections');
  }
  return client;
}

/**
 * A connection out of the database's pool for one holder alone, until released. Rejects when the
 * database was not opened over a pool; a wait for a free connection ends by the pool's own limit,
 * with the pool's reason. The holder gives it back before the database is closed: the close waits
 * for a connection taken only up to its limit, then rejects, and a local database's server is
 * stopped under the holder all the same. For a database this part opened, the connection has a
 * listener for its errors from the moment it is made, so an error while the holder does not
 * listen is logged and not thrown.
 */
export async function ownConnection(db: Database): Promise<PoolClient> {
  return poolOf(db).connect();
}

/** How many connections of the database's pool are handed out and not given back. */
export function takenConnections(db: Database): number {
  return takenCountOf(poolOf(db));
}
