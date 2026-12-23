import type { PoolClient, QueryConfig } from 'pg';
import { databaseOn, ownConnection } from '../../../database/index.ts';
import { reasonOf } from '../../../errors/index.ts';
import type { LeadLock, ReturnedJob, Returning } from '../../types/lead.ts';
import type { QueueStore } from '../../types/queue.ts';
import { returnAbandoned } from './abandoned.ts';

/** The advisory lock one program at a time holds to lead the queue; not the migrations' key. */
export const LEAD_LOCK_KEY = '7033906111210181';

/** How long each of the lock's two queries may wait for its answer. */
export const LEAD_QUERY_LIMIT_MS = 5000;

/** How long a return of the jobs left running may take; past it the lead is given up with it. */
export const RETURN_LIMIT_MS = 60_000;

const CONNECTION_ENDED = 'the connection ended';
const GIVEN_UP = 'the lead was given up before the jobs left running were returned';

/** A return under way. It ends once: by its answer, by its limit, or cut. */
interface ReturnUnderWay {
  done: Promise<ReturnedJob[]>;
  /** Ends the return with the error, unless it has ended. */
  cut(error: Error): void;
}

/** The returns of a lead, one at a time, and the cut of the one under way. */
type Returns = Pick<LeadLock, 'returnAbandoned'> & {
  /** Ends the return under way with the error: whether there was one. */
  cut(error: Error): boolean;
};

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

/**
 * Starts the return and its limit. As the return ends, however it ends, onEnded is called; when
 * the limit ended it, onLimit next. What the transaction does after the return has ended is handled
 * and dropped.
 */
function startReturn(
  run: () => Promise<ReturnedJob[]>,
  onLimit: () => void,
  onEnded: () => void,
): ReturnUnderWay {
  const ended = Promise.withResolvers<ReturnedJob[]>();
  let isEnded = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = (settle: () => void): void => {
    if (isEnded) {
      return;
    }
    isEnded = true;
    clearTimeout(timer);
    onEnded();
    settle();
  };
  const cut = (error: Error): void => end(() => ended.reject(error));
  timer = setTimeout(() => {
    cut(new Error(`the jobs left running were not returned within ${RETURN_LIMIT_MS} ms`));
    onLimit();
  }, RETURN_LIMIT_MS);
  let answer: Promise<ReturnedJob[]>;
  try {
    answer = run();
  } catch (error) {
    // A returning that throws instead of giving a promise has failed as its rejection would.
    answer = Promise.reject(error);
  }
  void answer.then(
    (returned) => end(() => ended.resolve(returned)),
    (error: unknown) => end(() => ended.reject(error)),
  );
  return { done: ended.promise, cut };
}

/**
 * The returns of the lead on its connection, while it is held and one at a time. onLimit is called
 * when a return did not end within its limit.
 */
function returnsOn(
  client: PoolClient,
  returning: Returning,
  isHeld: () => boolean,
  onLimit: () => void,
): Returns {
  let underWay: ReturnUnderWay | null = null;
  const returnLeft = (exceptIds: readonly number[] = []): Promise<ReturnedJob[]> => {
    if (!isHeld()) {
      return Promise.reject(new Error('the lead is not held'));
    }
    if (underWay !== null) {
      return Promise.reject(new Error('a return is already under way'));
    }
    // Copied at the call: a caller that changes its list while the return runs does not change it.
    const leftOut = [...exceptIds];
    underWay = startReturn(
      () => returning(client, leftOut),
      onLimit,
      () => {
        underWay = null;
      },
    );
    return underWay.done;
  };
  const cut = (error: Error): boolean => {
    if (underWay === null) {
      return false;
    }
    underWay.cut(error);
    return true;
  };
  return { returnAbandoned: returnLeft, cut };
}

/** What the lead's session has said, as its connection tells it, until stop() is called. */
interface Heard {
  /** The message of the first error the connection raised; null while it raised none. */
  firstError: string | null;
  /**
   * The last error the server sent and did not follow with its readiness: the server says it is
   * ready after every error but one that ends the session. Null while there is none.
   */
  lastWord: string | null;
  /** Stops listening to the connection. */
  stop(): void;
}

/** Listens to what the connection's session says, until stop() is called. */
function heardOn(client: PoolClient): Heard {
  const onError = (error: Error): void => {
    heard.firstError ??= error.message;
  };
  const onErrorMessage = (message: unknown): void => {
    heard.lastWord = reasonOf(message);
  };
  const onReady = (): void => {
    heard.lastWord = null;
  };
  const heard: Heard = {
    firstError: null,
    lastWord: null,
    stop: () => {
      client.off('error', onError);
      client.connection.off('errorMessage', onErrorMessage);
      client.connection.off('readyForQuery', onReady);
    },
  };
  client.on('error', onError);
  client.connection.on('errorMessage', onErrorMessage);
  client.connection.on('readyForQuery', onReady);
  return heard;
}

/** The failure of a return that the end of the lead's session cut short, with its reason. */
function sessionEnded(reason: string, cause?: unknown): Error {
  return new Error(
    `the lead's session ended before the jobs left running were returned: ${reason}`,
    { cause },
  );
}

/** The lead held by the connection's session: lost when the session ends, given up on release. */
function heldBy(
  client: PoolClient,
  onLost: (reason: string) => void,
  returning: Returning,
): LeadLock {
  let isHeld = true;
  const heard = heardOn(client);
  // The lead is no longer held, and nothing more of its session is heard: a session that ends
  // after this is not a loss.
  const stopHolding = (): void => {
    isHeld = false;
    heard.stop();
    client.off('end', onEnd);
  };
  const lose = (reason: string, cause?: unknown): void => {
    if (!isHeld) {
      return;
    }
    stopHolding();
    // Back in the pool before the loss is heard: whoever hears it may close the database, and a
    // close waits for a connection taken only up to its limit, then rejects with the count taken.
    client.release(true);
    returns.cut(sessionEnded(reason, cause));
    onLost(reason);
  };
  // A return that fails after the connection raised an error failed because the session ended.
  const told: Returning = async (connection, exceptIds) => {
    try {
      return await returning(connection, exceptIds);
    } catch (error) {
      if (!isHeld || heard.firstError === null) {
        throw error;
      }
      const reason = heard.lastWord ?? heard.firstError;
      lose(reason, error);
      throw sessionEnded(reason, error);
    }
  };
  // A return past its limit: the session is ended with no unlock, and the lead with it.
  const returns = returnsOn(
    client,
    told,
    () => isHeld,
    () => {
      stopHolding();
      client.release(true);
    },
  );
  const onEnd = (): void => {
    lose(heard.lastWord ?? heard.firstError ?? CONNECTION_ENDED);
  };
  client.once('end', onEnd);
  const giveUp = async (): Promise<void> => {
    if (!isHeld) {
      return;
    }
    // Safe to stop listening before the unlock: the listener the database part put on every
    // connection of its pool stays, so an error meanwhile is logged and not thrown.
    stopHolding();
    // The connection takes queries in turn: an unlock would run between two statements of the
    // return's open transaction and free the lead before the return has landed. Ending the session
    // rolls the return back, unless its commit had already reached the server; either way the lead
    // is free only after it.
    if (returns.cut(new Error(GIVEN_UP))) {
      client.release(true);
      return;
    }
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
  return { isHeld: () => isHeld, returnAbandoned: returns.returnAbandoned, release };
}

/**
 * The lead on a connection taken for it: asks for the lock, and gives the connection back when it
 * is not given. The lock's return runs returning on that connection.
 */
export async function leadOn(
  client: PoolClient,
  onLost: (reason: string) => void,
  returning: Returning,
): Promise<LeadLock | null> {
  const isTaken = await tryLock(client);
  if (!isTaken) {
    client.release();
    return null;
  }
  return heldBy(client, onLost, returning);
}

/**
 * Takes the lead of the queue on a connection of its own, or null when another session holds it.
 * onLost is called once, with the reason of the session's end: the last error the server sent and
 * did not follow with its readiness, else the driver's first error. It is called when the session
 * ends before release and before a return past its limit ends it. onLost must not throw; when it
 * is called the connection is already back in the pool. The lock's return runs in the lead's own
 * session.
 */
export async function takeLead(
  store: QueueStore,
  onLost: (reason: string) => void,
): Promise<LeadLock | null> {
  const returning: Returning = (client, exceptIds) =>
    returnAbandoned({ db: databaseOn(client), now: store.now }, exceptIds);
  return leadOn(await ownConnection(store.db), onLost, returning);
}
