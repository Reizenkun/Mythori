import type { Pool } from 'pg';

/**
 * Makes every caller who comes from now on wait at most `waitMs`. pg's pool has one limit for two
 * waits, a caller's behind a full pool and the opening of a new connection, and reads it when a
 * caller comes. Opening a connection to the file's server was measured at up to 323 ms on a quiet
 * machine and 645 ms beside a full run, so a test opens the connections it needs under the
 * program's limit and shortens the wait only after.
 */
export function shortenWait(pool: Pool, waitMs: number): void {
  pool.options.connectionTimeoutMillis = waitMs;
}
