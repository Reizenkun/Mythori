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
 * database was not opened over a pool, and when none comes free within the limit.
 */
export async function ownConnection(db: Database, limitMs: number): Promise<PoolClient> {
  const pool = poolOf(db);
  const given = Promise.withResolvers<PoolClient>();
  let isPastLimit = false;
  const timer = setTimeout(() => {
    isPastLimit = true;
    given.reject(new Error(`no connection to the database came free within ${limitMs} ms`));
  }, limitMs);
  // pg drops a waiter only at the pool's own wait limit, which the part's pools leave unset, so a
  // connection that comes after this limit still comes, and goes back to the pool at once.
  const arrived = (client: PoolClient): void => {
    clearTimeout(timer);
    if (isPastLimit) {
      client.release();
      return;
    }
    given.resolve(client);
  };
  const refused = (error: unknown): void => {
    clearTimeout(timer);
    // Past the limit the caller already has its rejection: this one changes nothing.
    given.reject(error);
  };
  pool.connect().then(arrived, refused);
  return given.promise;
}
