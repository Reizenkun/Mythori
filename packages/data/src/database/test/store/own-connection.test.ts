import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { connect, localPoolConfig, takenCountOf } from '../../store/connect.ts';
import { ownConnection, takenConnections } from '../../store/own-connection.ts';
import type { Database } from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import { shortenWait } from '../pool-wait.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

// The pool's own wait for a free connection: short enough to keep the tests quick, long enough
// that a query on a taken connection ends first.
const WAIT_MS = 300;
// Where a Node timer makes the wait and the code does not read its clock again, a test's bound
// is the limit less this: a timer can fire early by Date.now(), and a 50 ms timer came out 48 ms
// on Linux.
const EARLY_TIMER_MS = 5;
const POLL_MS = 5;
const POLL_LIMIT_MS = 2000;

let testServer: TestServer;
const pools: Pool[] = [];
const taken: PoolClient[] = [];

/**
 * A database over a pool of its own, as the part opens one: pg's default size, the part's own
 * wait for a connection, and what the pool logs kept in the list given.
 */
async function pooledDatabase(log: string[] = []): Promise<{ db: Database; pool: Pool }> {
  const config = localPoolConfig(testServer.server.port, testServer.password);
  const pool = await connect(config, (text) => {
    log.push(text);
  });
  pools.push(pool);
  return { db: drizzle({ client: pool }), pool };
}

/** Takes every connection the pool has room for, so that the next taker waits: their count. */
async function takeAll(pool: Pool): Promise<number> {
  const size = pool.options.max;
  if (size === undefined) {
    throw new Error('the pool does not say its size');
  }
  while (taken.length < size) {
    taken.push(await pool.connect());
  }
  return size;
}

/** Polls the pool until the check holds; fails with what it waited for after a deadline. */
async function untilPool(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + POLL_LIMIT_MS;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`the pool did not come to ${what} within ${POLL_LIMIT_MS} ms`);
    }
    await delay(POLL_MS);
  }
}

async function answerOf(client: PoolClient): Promise<unknown> {
  const result = await client.query('select 1 as one');
  return result.rows[0]?.one;
}

beforeAll(async () => {
  testServer = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterEach(async () => {
  for (const client of taken.splice(0)) {
    client.release();
  }
  for (const pool of pools.splice(0)) {
    await pool.end();
  }
});

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(() => testServer?.stop());
}, DATABASE_TEST_TIMEOUT_MS);

describe('ownConnection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('gives a connection that answers, and returns it to the pool on release', async () => {
    const { db, pool } = await pooledDatabase();
    const client = await ownConnection(db);
    expect(pool.idleCount).toBe(pool.totalCount - 1);
    expect(await answerOf(client)).toBe(1);
    client.release();
    expect(pool.idleCount).toBe(pool.totalCount);
    expect(pool.waitingCount).toBe(0);
  });

  test("with every connection taken, rejects by the pool's limit and says what the pool held", async () => {
    const { db, pool } = await pooledDatabase();
    const size = await takeAll(pool);
    shortenWait(pool, WAIT_MS);
    const before = Date.now();
    const waiting = ownConnection(db);
    await expect(waiting).rejects.toThrow(`came free in ${WAIT_MS} ms`);
    expect(Date.now() - before).toBeGreaterThanOrEqual(WAIT_MS - EARLY_TIMER_MS);
    await expect(waiting).rejects.toThrow(`${size} of ${size} taken`);
  });

  test('a wait that ran out leaves no waiter in the pool', async () => {
    const { db, pool } = await pooledDatabase();
    await takeAll(pool);
    shortenWait(pool, WAIT_MS);
    await expect(ownConnection(db)).rejects.toThrow(`came free in ${WAIT_MS} ms`);
    expect(pool.waitingCount).toBe(0);
    taken.pop()?.release();
    const eleventh = await ownConnection(db);
    taken.push(eleventh);
    expect(await answerOf(eleventh)).toBe(1);
    expect(pool.totalCount).toBe(taken.length);
  });

  test('gives a connection freed before the limit to the one who waits', async () => {
    const { db, pool } = await pooledDatabase();
    await takeAll(pool);
    const waiting = ownConnection(db);
    await untilPool(() => pool.waitingCount === 1, 'one waiter');
    taken.pop()?.release();
    const client = await waiting;
    taken.push(client);
    expect(await answerOf(client)).toBe(1);
    expect(pool.totalCount).toBe(taken.length);
  });

  test('a connection destroyed on release frees its place', async () => {
    const { db, pool } = await pooledDatabase();
    const destroyed = await ownConnection(db);
    expect(takenCountOf(pool)).toBe(1);
    destroyed.release(true);
    expect(takenCountOf(pool)).toBe(0);
    const next = await ownConnection(db);
    taken.push(next);
    expect(await answerOf(next)).toBe(1);
    expect(takenCountOf(pool)).toBe(1);
  });

  test('refuses a database made over a single client', async () => {
    const client = new pg.Client(localPoolConfig(testServer.server.port, testServer.password));
    const db = drizzle({ client });
    await expect(ownConnection(db)).rejects.toThrow('not opened over a pool');
  });

  test('a connection taken for one holder is never without a listener for its errors', async () => {
    const log: string[] = [];
    const { db } = await pooledDatabase(log);
    const client = await ownConnection(db);
    // Released after the test, whatever comes of it: the pool's close waits for it.
    taken.push(client);
    expect(() => client.emit('error', new Error('cut'))).not.toThrow();
    expect(log).toEqual(['the database connection was lost: cut\n']);
  });
});

describe('takenConnections', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('counts the connections of the pool handed out and not given back', async () => {
    const { db } = await pooledDatabase();
    expect(takenConnections(db)).toBe(0);
    const client = await ownConnection(db);
    expect(takenConnections(db)).toBe(1);
    client.release();
    expect(takenConnections(db)).toBe(0);
  });

  test('refuses a pool the part did not open, which keeps no such count', async () => {
    const pool = new pg.Pool(localPoolConfig(testServer.server.port, testServer.password));
    pools.push(pool);
    expect(() => takenConnections(drizzle({ client: pool }))).toThrow('keeps no count');
  });

  test('refuses a database made over a single client', () => {
    const client = new pg.Client(localPoolConfig(testServer.server.port, testServer.password));
    expect(() => takenConnections(drizzle({ client }))).toThrow('not opened over a pool');
  });
});
