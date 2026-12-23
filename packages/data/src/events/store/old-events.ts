import type { QueryConfig } from 'pg';
import type { Database } from '../../database/index.ts';
import { ownConnection } from '../../database/index.ts';

/**
 * How long a stored event is kept: seven days of 24 hours. A calendar day is 23 or 25 hours when
 * the clocks change.
 */
export const EVENT_KEEP_HOURS = 7 * 24;

/**
 * The longest the server works on the removal's statement; it ends it by itself, also after the
 * client left.
 */
export const OLD_EVENTS_STATEMENT_LIMIT_MS = 4_000;

/**
 * The longest the answer is waited for: longer than the server's limit, so the server's own reason
 * comes first.
 */
export const OLD_EVENTS_ANSWER_LIMIT_MS = 6_000;

/** A query with the time its answer may take: pg reads query_timeout there, its types do not. */
type TimedQuery = QueryConfig & { query_timeout: number };

// One string: the server has the whole transaction from one exchange. The limit is the
// transaction's alone, so the connection goes back to the pool without it. The command that sets
// it refuses a bound parameter: the text is built from the constants alone. The events that go are
// a run of the lowest ids, whatever their ages: a stream tells a client that events it missed were
// removed by the lowest id left, and would pass a hole above it in silence. The newest one stays:
// on an empty table every position of a client is unknown.
const REMOVAL: TimedQuery = {
  text: `begin;
    set local statement_timeout = ${OLD_EVENTS_STATEMENT_LIMIT_MS};
    delete from events
     where id < coalesce(
       (select min(id) from events where created_at >= now() - interval '${EVENT_KEEP_HOURS} hours'),
       (select max(id) from events));
    commit`,
  query_timeout: OLD_EVENTS_ANSWER_LIMIT_MS,
};

/**
 * Removes the events below the first one younger than EVENT_KEEP_HOURS; when every event is older,
 * all but the newest. Rejects with the pool's or the driver's own error; after a rejection the
 * rows may be removed or not. Leaves no connection taken.
 */
export async function removeOldEvents(db: Database): Promise<void> {
  const client = await ownConnection(db);
  try {
    await client.query(REMOVAL);
  } catch (error) {
    // Destroyed, not given back: it may be inside a failed transaction or still wait for its
    // statement. Its closing is not waited for.
    client.release(true);
    throw error;
  }
  client.release();
}
