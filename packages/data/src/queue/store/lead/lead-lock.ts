import type { PoolClient, QueryConfig } from 'pg';
import type { Database } from '../../../database/index.ts';
import { ownConnection } from '../../../database/index.ts';
import { reasonOf } from '../../../errors/index.ts';
import type { LeadLock } from '../../types/lead.ts';

/** The advisory lock one program at a time holds to lead the queue; not the migrations' key. */
export const LEAD_LOCK_KEY = '7033906111210181';

/** How long each of the lock's two queries may wait for its answer. */
export const LEAD_QUERY_LIMIT_MS = 5000;

const CONNECTION_ENDED = 'the connection ended';

/** A query with the time its answer may take: pg reads query_timeout there, its types do not. */
type TimedQuery = QueryConfig & { query_timeout: number };

function lockQuery(text: string): TimedQuery {
  return { text, values: [LEAD_LOCK_KEY], query_timeout: LEAD_QUERY_LIMIT_MS };
}

/** Whether the server gave the lock to the connection's session. */
async function tryLock(client: PoolClient): Promise<boolean> {
  try {
    const result = await client.query<{ held: boolean }>(
      lockQuery('select pg_try_advisory_lock($1::bigint) as held'),
    );
    return result.rows[0]?.held === true;
  } catch (error) {
    // Measured: a query past its time limit keeps the connection busy until its statement ends,
    // so the connection is destroyed rather than given back.
    client.release(true);
    throw new Error(`could not ask for the lead of the queue: ${reasonOf(error)}`, {
      cause: error,
    });
  }
}

/** The lead held by the connection's session: lost when the session ends, given up on release. */
function heldBy(client: PoolClient, onLost: (reason: string) => void): LeadLock {
  let isHeld = true;
  let firstError: string | null = null;
  const onError = (error: Error): void => {
    firstError ??= error.message;
  };
  // The lead is no longer held, and nothing more of its session is heard: a session that ends
  // after this is not a loss.
  const stopHolding = (): void => {
    isHeld = false;
    client.off('error', onError);
    client.off('end', onEnd);
  };
  const onEnd = (): void => {
    stopHolding();
    // Back in the pool before the loss is heard: whoever hears it may close the database, and a
    // close waits for a connection taken only up to its limit, then rejects with the count taken.
    client.release(true);
    onLost(firstError ?? CONNECTION_ENDED);
  };
  client.on('error', onError);
  client.once('end', onEnd);
  const giveUp = async (): Promise<void> => {
    if (!isHeld) {
      return;
    }
    // Safe to stop listening before the unlock: the listener the database part put on every
    // connection of its pool stays, so an error meanwhile is logged and not thrown.
    stopHolding();
    try {
      await client.query(lockQuery('select pg_advisory_unlock($1::bigint)'));
    } catch {
      // The session ends below, and the lock with it, however many times it was counted.
    }
    client.release(true);
  };
  let releasing: Promise<void> | null = null;
  const release = (): Promise<void> => {
    releasing ??= giveUp();
    return releasing;
  };
  return { isHeld: () => isHeld, release };
}

/**
 * The lead on a connection taken for it: asks for the lock, and gives the connection back when it
 * is not given.
 */
export async function leadOn(
  client: PoolClient,
  onLost: (reason: string) => void,
): Promise<LeadLock | null> {
  const isTaken = await tryLock(client);
  if (!isTaken) {
    client.release();
    return null;
  }
  return heldBy(client, onLost);
}

/**
 * Takes the lead of the queue on a connection of its own, or null when another session holds it.
 * onLost is called once, with the driver's first reason, when the session ends before release.
 * onLost must not throw; when it is called the connection is already back in the pool.
 */
export async function takeLead(
  db: Database,
  onLost: (reason: string) => void,
): Promise<LeadLock | null> {
  return leadOn(await ownConnection(db), onLost);
}
