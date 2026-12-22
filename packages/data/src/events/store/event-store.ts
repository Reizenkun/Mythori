import { and, asc, eq, gt, inArray, max, min } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../../database/index.ts';
import { events, ownConnection } from '../../database/index.ts';
import { reasonOf } from '../../errors/index.ts';
import { EventOutcomeUnknownError } from '../tools/outcome-unknown.ts';
import type { EventBounds, EventScope, EventStore, HubEvent, NewEvent } from '../types/events.ts';

/**
 * The longest an event's insert takes once it has its connection: the publishes of a hub wait for
 * one another, so an insert that never ended would hold every later event.
 */
export const EVENT_INSERT_LIMIT_MS = 4_000;

/** PostgreSQL's SQLSTATE of a statement ended before its end, here by the limit the insert sets. */
const QUERY_CANCELED = '57014';

const LIMIT_PASSED = `the event's insert did not answer within ${EVENT_INSERT_LIMIT_MS} ms`;
const COMMIT_NOT_ANSWERED = `its commit did not answer within ${EVENT_INSERT_LIMIT_MS} ms`;

// The server's own limit: a session that waits for a lock does not see that its client is gone.
// It ends the insert's statement and not the commit. It is the transaction's alone, so the
// connection goes back to the pool without it. The command refuses a bound parameter: its text is
// built from the constant alone.
const BEGIN = `begin; set local statement_timeout = ${EVENT_INSERT_LIMIT_MS}`;

const INSERT = `insert into events (workspace_id, channel, type, payload)
  values ($1, $2, $3, $4::jsonb) returning id, created_at`;

type Inserted = Awaited<ReturnType<EventStore['insert']>>;

/** The row as the driver gives it: a bigint comes as text. */
interface InsertedRow {
  id: string;
  created_at: Date;
}

/** How far an insert has come: a failure once its commit is sent does not say what is stored. */
interface InsertProgress {
  isCommitSent: boolean;
}

/** The events of the database. An insert ends within its limit and leaves no connection taken. */
export function createEventStore(db: Database): EventStore {
  return {
    insert: (event) => insertEvent(db, event),
    page: (scope, afterId, limit) => pageOf(db, scope, afterId, limit),
    bounds: () => boundsOf(db),
  };
}

async function insertEvent(db: Database, event: NewEvent): Promise<Inserted> {
  let client: PoolClient;
  let values: string[];
  try {
    // Written out before the wait for a connection: the caller may change its event meanwhile.
    values = [event.workspaceId, event.channel, event.type, JSON.stringify(event.payload)];
    client = await ownConnection(db);
  } catch (error) {
    throw notStored(error);
  }
  return insertOn(client, values);
}

/** The insert on the connection taken for it, which it gives back or, on a failure, destroys. */
async function insertOn(client: PoolClient, values: string[]): Promise<Inserted> {
  const progress: InsertProgress = { isCommitSent: false };
  const givenUp = new AbortController();
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    givenUp.abort();
    const isUnknown = progress.isCommitSent;
    late.reject(
      isUnknown ? new EventOutcomeUnknownError(COMMIT_NOT_ANSWERED) : new Error(LIMIT_PASSED),
    );
  }, EVENT_INSERT_LIMIT_MS);
  let inserted: Inserted;
  try {
    // The race hears a rejection of the statements that comes after the limit, and drops it.
    const sent = sendInsert(client, values, progress, givenUp.signal);
    inserted = await Promise.race([sent, late.promise]);
  } catch (error) {
    // Destroyed, not given back: it may be inside a failed transaction or still wait for its
    // statement. Its closing is not waited for.
    client.release(true);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  client.release();
  return inserted;
}

/** The transaction's three exchanges; once the insert is given up, nothing more is sent. */
async function sendInsert(
  client: PoolClient,
  values: string[],
  progress: InsertProgress,
  givenUp: AbortSignal,
): Promise<Inserted> {
  try {
    await client.query(BEGIN);
    givenUp.throwIfAborted();
    const result = await client.query<InsertedRow>(INSERT, values);
    givenUp.throwIfAborted();
    const [row] = result.rows;
    if (row === undefined) {
      throw new Error('the insert gave no row back');
    }
    const inserted = { id: Number(row.id), createdAt: row.created_at.getTime() };
    progress.isCommitSent = true;
    await client.query('commit');
    return inserted;
  } catch (error) {
    throw insertFailure(error, progress);
  }
}

function insertFailure(error: unknown, progress: InsertProgress): Error {
  if (progress.isCommitSent) {
    return new EventOutcomeUnknownError(`its commit failed: ${reasonOf(error)}`, error);
  }
  if (isCanceled(error)) {
    return new Error(LIMIT_PASSED, { cause: error });
  }
  return notStored(error);
}

function isCanceled(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === QUERY_CANCELED;
}

function notStored(error: unknown): Error {
  return new Error(`the event was not stored: ${reasonOf(error)}`, { cause: error });
}

async function pageOf(
  db: Database,
  scope: EventScope,
  afterId: number,
  limit: number,
): Promise<HubEvent[]> {
  const { workspaceId, channels } = scope;
  if (channels !== null && channels.length === 0) {
    return [];
  }
  const isOfChannels = channels === null ? undefined : inArray(events.channel, [...channels]);
  const rows = await db
    .select()
    .from(events)
    .where(and(eq(events.workspaceId, workspaceId), gt(events.id, afterId), isOfChannels))
    .orderBy(asc(events.id))
    .limit(limit);
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.getTime() }));
}

async function boundsOf(db: Database): Promise<EventBounds | null> {
  const [bounds] = await db.select({ oldest: min(events.id), newest: max(events.id) }).from(events);
  const oldest = bounds?.oldest ?? null;
  const newest = bounds?.newest ?? null;
  return oldest === null || newest === null ? null : { oldest, newest };
}
