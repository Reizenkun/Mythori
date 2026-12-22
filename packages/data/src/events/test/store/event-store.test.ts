import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { events, ownConnection, takenConnections, workspaces } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import {
  createEventStore,
  EVENT_INSERT_LIMIT_MS,
  EVENT_READ_LIMIT_MS,
} from '../../store/event-store.ts';
import { EventHub } from '../../tools/hub.ts';
import { EventNotStoredError } from '../../tools/not-stored.ts';
import { EventOutcomeUnknownError } from '../../tools/outcome-unknown.ts';
import { streamEvents } from '../../tools/stream.ts';
import type { EventStore, NewEvent } from '../../types/events.ts';
import { countListeners } from '../listener-count.ts';

// How long a test waits for the server's sessions to come to a state, and for what it asked of
// the store to settle. Each is over in seconds on a quiet machine; the server's own limit is 4 s
// of it.
const SESSION_WAIT_LIMIT_MS = 30_000;
const SETTLE_LIMIT_MS = 30_000;
const SESSION_POLL_MS = 20;
// Longer than the waits of one test together, so that a wait that ran out says what it waited for.
const STORE_TEST_TIMEOUT_MS = 120_000;

const LIMIT_PASSED = `the event's insert did not answer within ${EVENT_INSERT_LIMIT_MS} ms`;
const READ_LIMIT_PASSED = `the events' read did not answer within ${EVENT_READ_LIMIT_MS} ms`;
/** The SQLSTATE of a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
/** The SQLSTATE of a text that is no value of its column's type. */
const INVALID_TEXT = '22P02';
/** The SQLSTATE of a statement the server ended by the limit set for it. */
const QUERY_CANCELED = '57014';

const WAITS_FOR_LOCK = "wait_event_type = 'Lock'";
const IS_AT_WORK = "state <> 'idle'";
const IS_IN_TRANSACTION = "state like 'idle in transaction%'";

const PAGE_LIMIT = 100;

// Taken before any test fakes the timers.
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;

let database: TestDatabase;
let db: Database;
let store: EventStore;
let workspaceId: string;
let otherWorkspaceId: string;

function jobFailed(event: Partial<NewEvent> = {}): NewEvent {
  const payload = { id: 7, kind: 'translate', scope: 'scene', code: 'timeout', isFinal: false };
  return { workspaceId, channel: WORK_CHANNEL, type: 'job.failed', payload, ...event };
}

/** What the promise gives; throws when it does not settle in time. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = realSetTimeout(() => {
    late.reject(new Error(`${what} did not come within ${SETTLE_LIMIT_MS} ms`));
  }, SETTLE_LIMIT_MS);
  try {
    return await Promise.race([promise, late.promise]);
  } finally {
    realClearTimeout(timer);
  }
}

/** The error the promise rejects with; throws when it is taken, or not settled in time. */
async function refusalOf(promise: Promise<unknown>): Promise<Error> {
  const refused = promise.then(
    () => {
      throw new Error('the call was not refused');
    },
    (error: unknown) => error as Error,
  );
  return within(refused, 'the refusal');
}

/** Every session of the database but the watcher's own that meets the condition, counted. */
async function countSessions(watcher: PoolClient, condition: string): Promise<number> {
  // Inside a transaction the server shows the sessions as they were at its first look.
  await watcher.query('select pg_stat_clear_snapshot()');
  const result = await watcher.query<{ sessions: number }>(
    `select count(*)::int as sessions from pg_stat_activity
      where backend_type = 'client backend' and datname = current_database()
        and pid <> pg_backend_pid() and ${condition}`,
  );
  return result.rows[0]?.sessions ?? Number.NaN;
}

/** Resolves once `count` other sessions meet the condition; throws when they do not in time. */
async function untilSessions(watcher: PoolClient, condition: string, count: number): Promise<void> {
  const deadline = performance.now() + SESSION_WAIT_LIMIT_MS;
  let counted = Number.NaN;
  while (performance.now() < deadline) {
    counted = await countSessions(watcher, condition);
    if (counted === count) {
      return;
    }
    await delay(SESSION_POLL_MS);
  }
  throw new Error(
    `${counted} sessions, not ${count}, had ${condition} after ${SESSION_WAIT_LIMIT_MS} ms`,
  );
}

/**
 * Leaves this many connections open in the pool: on a loaded machine the opening of one can take
 * longer than the limit of a read that already has its own.
 */
async function openConnections(count: number): Promise<void> {
  const opened = await Promise.all(Array.from({ length: count }, () => ownConnection(db)));
  for (const client of opened) {
    client.release();
  }
}

/** Runs the work while a connection of its own holds the whole table of events locked. */
async function withEventsLocked(work: (holder: PoolClient) => Promise<void>): Promise<void> {
  const holder = await ownConnection(db);
  try {
    await holder.query('begin; lock table events in access exclusive mode');
    await work(holder);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
}

/** Lets the test answer each commit, given the call that sends it; every other query passes. */
function answerCommits(answer: (send: () => Promise<unknown>) => Promise<unknown>): void {
  const query: (...given: never[]) => unknown = pg.Client.prototype.query;
  function answered(this: pg.Client, ...given: never[]): unknown {
    const send = (): unknown => Reflect.apply(query, this, given);
    const isCommit = Object.is(given[0], 'commit');
    return isCommit ? answer(send as () => Promise<unknown>) : send();
  }
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(answered as never);
}

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
  workspaceId = database.workspaceId;
  otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: database.userId });
  store = createEventStore(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await db.execute(sql`truncate ${events} restart identity`);
}, TEST_DATABASE_TIMEOUT_MS);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('insert', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  test('answers the id and the time as numbers, and a page gives the same event back', async () => {
    const payload = {
      job: { id: 7, scope: { scene: 'пролог', line: null } },
      halves: [8, 9],
      reason: 'Größe, 理由, причина',
    };
    const event = jobFailed({ payload });
    const { id, createdAt } = await store.insert(event);
    expect(id).toBe(1);
    expect(createdAt).toEqual(expect.any(Number));
    const page = await store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT);
    expect(page).toEqual([{ ...event, id, createdAt }]);
  });

  test("the time is the database's, whatever the program's clock says", async () => {
    const databaseClock = async (): Promise<number> => {
      const result = await db.execute<{ ms: number }>(
        sql`select floor(extract(epoch from clock_timestamp()) * 1000)::float8 as ms`,
      );
      return result.rows[0]?.ms ?? Number.NaN;
    };
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2001, 0, 1) });
    const before = await databaseClock();
    const { createdAt } = await store.insert(jobFailed());
    const after = await databaseClock();
    expect(new Date().getUTCFullYear()).toBe(2001);
    expect(createdAt).toBeGreaterThanOrEqual(before);
    expect(createdAt).toBeLessThanOrEqual(after);
  });

  test('gives its connection back', async () => {
    const taken = takenConnections(db);
    await store.insert(jobFailed());
    expect(takenConnections(db)).toBe(taken);
  });

  test('stores the event as it was at the call, though the caller changes it meanwhile', async () => {
    const payload = { code: 'timeout', halves: [8, 9] };
    const event = jobFailed({ payload });
    const inserting = store.insert(event);
    event.channel = 'project-1';
    event.type = 'job.split';
    payload.code = 'refused';
    payload.halves.push(10);
    const { id, createdAt } = await inserting;
    const page = await store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT);
    const asCalled = jobFailed({ payload: { code: 'timeout', halves: [8, 9] } });
    expect(page).toEqual([{ ...asCalled, id, createdAt }]);
  });

  test("an event the database refuses rejects with the database's reason, and its connection goes back to no one inside the failed transaction", async () => {
    const taken = takenConnections(db);
    const refusal = await refusalOf(store.insert(jobFailed({ workspaceId: randomUUIDv7() })));
    expect(refusal).toBeInstanceOf(EventNotStoredError);
    expect(refusal.message).toMatch(/^the event was not stored: .*foreign key/);
    expect(refusal.cause).toMatchObject({ code: FOREIGN_KEY_VIOLATION });
    expect(takenConnections(db)).toBe(taken);

    const watcher = await ownConnection(db);
    try {
      await untilSessions(watcher, IS_IN_TRANSACTION, 0);
    } finally {
      watcher.release();
    }
    const { id } = await store.insert(jobFailed());
    const page = await store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT);
    expect(page.map((event) => event.id)).toEqual([id]);
  });
});

describe('the limit of an insert', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  test('an insert that waits past it is given up: no connection is left taken, the server ends its session while the lock still stands, and no row comes after', async () => {
    await withEventsLocked(async (holder) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const refused = refusalOf(store.insert(jobFailed()));
      await untilSessions(holder, WAITS_FOR_LOCK, 1);
      vi.advanceTimersByTime(EVENT_INSERT_LIMIT_MS);
      const refusal = await refused;
      expect(refusal.message).toBe(LIMIT_PASSED);
      expect(refusal.cause).toBeUndefined();
      expect(takenConnections(db)).toBe(taken);
      await untilSessions(holder, IS_AT_WORK, 0);
    });
    expect(await store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT)).toEqual([]);
    expect(await store.bounds()).toBeNull();
  });

  test("the server's own limit ends an insert the program's clock does not, in the same words", async () => {
    await withEventsLocked(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const refusal = await refusalOf(store.insert(jobFailed()));
      expect(refusal.message).toBe(LIMIT_PASSED);
      expect(refusal.cause).toMatchObject({ code: QUERY_CANCELED });
      expect(takenConnections(db)).toBe(taken);
    });
    expect(await store.bounds()).toBeNull();
    const { id } = await store.insert(jobFailed());
    expect(await store.bounds()).toEqual({ oldest: id, newest: id });
  });
});

describe('an insert whose commit was not answered', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  test('a commit that fails leaves the outcome unknown, with its reason, and ends its session', async () => {
    // The pool ends an idle connection by a timer of its own, before the wait for the sessions
    // would run out: a connection given back would be gone in time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const broken = new Error('Connection terminated unexpectedly');
    answerCommits(() => Promise.reject(broken));
    // Taken before the insert: taken after it, the watcher could be given the insert's own
    // connection, and a watcher does not count itself.
    const watcher = await ownConnection(db);
    try {
      const taken = takenConnections(db);
      const refusal = await refusalOf(store.insert(jobFailed()));
      expect(refusal).toBeInstanceOf(EventOutcomeUnknownError);
      expect(refusal.message).toBe(
        'the event may be stored or not: its commit failed: Connection terminated unexpectedly',
      );
      expect(refusal.cause).toBe(broken);
      expect(takenConnections(db)).toBe(taken);
      await untilSessions(watcher, IS_AT_WORK, 0);
    } finally {
      watcher.release();
    }
  });

  test('a commit whose answer does not come within the limit leaves the outcome unknown, though the row is stored', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const committed = Promise.withResolvers<void>();
    answerCommits(async (send) => {
      await send();
      committed.resolve();
      return new Promise(() => undefined);
    });
    const taken = takenConnections(db);
    const refused = refusalOf(store.insert(jobFailed()));
    // The refusal's own limit ends a wait for a commit that never came.
    await Promise.race([committed.promise, refused]);
    vi.advanceTimersByTime(EVENT_INSERT_LIMIT_MS);
    const refusal = await refused;
    expect(refusal).toBeInstanceOf(EventOutcomeUnknownError);
    expect(refusal.message).toBe(
      `the event may be stored or not: its commit did not answer within ${EVENT_INSERT_LIMIT_MS} ms`,
    );
    expect(refusal.cause).toBeUndefined();
    expect(takenConnections(db)).toBe(taken);

    vi.restoreAllMocks();
    const page = await store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT);
    expect(page).toMatchObject([jobFailed()]);
  });
});

describe('the limit of a read', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  test("the server's own limit ends a page the program's clock does not", async () => {
    await withEventsLocked(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const page = store.page({ workspaceId, channels: null }, 0, PAGE_LIMIT);
      const refusal = await refusalOf(page);
      expect(refusal.message).toBe(READ_LIMIT_PASSED);
      expect(refusal.cause).toMatchObject({ code: QUERY_CANCELED });
      expect(takenConnections(db)).toBe(taken);
    });
  });

  test('bounds that wait past it are given up: no connection is left taken, and the server ends their session while the lock still stands', async () => {
    await withEventsLocked(async (holder) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const taken = takenConnections(db);
      const refused = refusalOf(store.bounds());
      await untilSessions(holder, WAITS_FOR_LOCK, 1);
      vi.advanceTimersByTime(EVENT_READ_LIMIT_MS);
      const refusal = await refused;
      expect(refusal.message).toBe(READ_LIMIT_PASSED);
      expect(refusal.cause).toBeUndefined();
      expect(takenConnections(db)).toBe(taken);
      await untilSessions(holder, IS_AT_WORK, 0);
    });
  });

  test('streams whose clients left while their first read waits end within it and leave no listener, connection or session', async () => {
    const clients = [new AbortController(), new AbortController(), new AbortController()];
    // One more for the lock's holder.
    await openConnections(clients.length + 1);
    await withEventsLocked(async (holder) => {
      const hub = new EventHub(store);
      const listeners = countListeners(hub);
      const taken = takenConnections(db);
      const firstFrames = clients.map(({ signal }) => {
        const scope = { workspaceId, channels: null };
        return streamEvents(hub, { scope, lastEventId: null, signal }).next();
      });
      const settled = Promise.allSettled(firstFrames);
      await untilSessions(holder, WAITS_FOR_LOCK, clients.length);
      expect(listeners()).toBe(clients.length);
      for (const client of clients) {
        client.abort();
      }
      await within(settled, 'the end of the streams');
      expect(listeners()).toBe(0);
      expect(takenConnections(db)).toBe(taken);
      await untilSessions(holder, IS_AT_WORK, 0);
    });
  });

  test("a read the database refuses rejects with the database's reason, and its connection goes back to no one inside the failed transaction", async () => {
    const taken = takenConnections(db);
    const page = store.page({ workspaceId: 'no-uuid', channels: null }, 0, PAGE_LIMIT);
    const refusal = await refusalOf(page);
    expect(refusal.message).toMatch(/^the events could not be read: .*uuid/);
    expect(refusal.cause).toMatchObject({ code: INVALID_TEXT });
    expect(takenConnections(db)).toBe(taken);

    const watcher = await ownConnection(db);
    try {
      await untilSessions(watcher, IS_IN_TRANSACTION, 0);
    } finally {
      watcher.release();
    }
  });
});

describe('bounds', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  test('null on an empty table, then the least and the greatest id of every workspace', async () => {
    expect(await store.bounds()).toBeNull();
    await store.insert(jobFailed({ workspaceId: otherWorkspaceId }));
    await store.insert(jobFailed());
    await store.insert(jobFailed({ workspaceId: otherWorkspaceId }));
    expect(await store.bounds()).toEqual({ oldest: 1, newest: 3 });
  });
});

describe('page', { timeout: STORE_TEST_TIMEOUT_MS }, () => {
  // Event 2 is the other workspace's; 1 and 5 are on work, 3 on project-1, 4 on project-2.
  beforeEach(async () => {
    await store.insert(jobFailed());
    await store.insert(jobFailed({ workspaceId: otherWorkspaceId }));
    await store.insert(jobFailed({ channel: 'project-1' }));
    await store.insert(jobFailed({ channel: 'project-2' }));
    await store.insert(jobFailed());
  }, TEST_DATABASE_TIMEOUT_MS);

  test.each([
    { name: 'every channel', channels: null, afterId: 0, limit: PAGE_LIMIT, ids: [1, 3, 4, 5] },
    { name: 'one channel', channels: ['work'], afterId: 0, limit: PAGE_LIMIT, ids: [1, 5] },
    {
      name: 'several channels',
      channels: ['project-1', 'work'],
      afterId: 0,
      limit: PAGE_LIMIT,
      ids: [1, 3, 5],
    },
    { name: 'the rows after an id', channels: null, afterId: 3, limit: PAGE_LIMIT, ids: [4, 5] },
    { name: 'the first rows', channels: null, afterId: 0, limit: 2, ids: [1, 3] },
    {
      name: 'nothing after an id past 32 bits',
      channels: null,
      afterId: 2 ** 31,
      limit: PAGE_LIMIT,
      ids: [],
    },
    {
      name: 'nothing after the longest id a client can name',
      channels: null,
      afterId: 999_999_999_999_999,
      limit: PAGE_LIMIT,
      ids: [],
    },
  ])('gives $name of the workspace, id ascending', async ({ channels, afterId, limit, ids }) => {
    const page = await store.page({ workspaceId, channels }, afterId, limit);
    expect(page.map((event) => event.id)).toEqual(ids);
  });

  test('an empty list of channels gives nothing and takes no connection', async () => {
    // A database with no pool behind it: asked for a connection, it throws.
    const unconnected = createEventStore({} as Database);
    expect(await unconnected.page({ workspaceId, channels: [] }, 0, PAGE_LIMIT)).toEqual([]);
  });

  test('reads the scope as it was at the call, though the caller changes it meanwhile', async () => {
    const channels = ['project-1'];
    const scope = { workspaceId, channels };
    const paging = store.page(scope, 0, PAGE_LIMIT);
    channels[0] = WORK_CHANNEL;
    scope.workspaceId = otherWorkspaceId;
    const page = await paging;
    expect(page.map((event) => event.id)).toEqual([3]);
  });
});
