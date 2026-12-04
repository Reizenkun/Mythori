import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { connect, localPoolConfig } from '../../store/connect.ts';
import { ownConnection } from '../../store/own-connection.ts';
import type { Database } from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import { DATABASE_TEST_TIMEOUT_MS, removeTemporaryDataFolders } from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

// Short enough to keep the tests quick, long enough that a query on a taken connection ends first.
const LIMIT_MS = 300;
// A wait the release in the test always comes before.
const LONG_LIMIT_MS = 5000;
// Where a Node timer makes the wait and the code does not read its clock again, a test's bound
// is the limit less this: a timer can fire early by Date.now(), and a 50 ms timer came out 48 ms
// on Linux.
const EARLY_TIMER_MS = 5;
const POLL_MS = 5;
const POLL_LIMIT_MS = 2000;

let testServer: TestServer;
const pools: Pool[] = [];
const taken: PoolClient[] = [];

/** A database over a pool of its own, as the part opens one: pg's default size. */
async function pooledDatabase(): Promise<{ db: Database; pool: Pool }> {
  const pool = await connect(
    localPoolConfig(testServer.server.port, testServer.password),
    () => {},
  );
  pools.push(pool);
  return { db: drizzle({ client: pool }), pool };
}

/** Takes every connection the pool has room for, so that the next taker waits. */
async function takeAll(pool: Pool): Promise<void> {
  const size = pool.options.max;
  if (size === undefined) {
    throw new Error('the pool does not say its size');
  }
  while (taken.length < size) {
    taken.push(await pool.connect());
  }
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
  await testServer?.stop();
  await removeTemporaryDataFolders();
}, DATABASE_TEST_TIMEOUT_MS);

describe('ownConnection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('gives a connection that answers, and returns it to the pool on release', async () => {
    const { db, pool } = await pooledDatabase();
    const client = await ownConnection(db, LIMIT_MS);
    expect(pool.idleCount).toBe(pool.totalCount - 1);
    expect(await answerOf(client)).toBe(1);
    client.release();
    expect(pool.idleCount).toBe(pool.totalCount);
    expect(pool.waitingCount).toBe(0);
  });

  test('with every connection taken, rejects after the limit and names it', async () => {
    const { db, pool } = await pooledDatabase();
    await takeAll(pool);
    const before = Date.now();
    const waiting = ownConnection(db, LIMIT_MS);
    await expect(waiting).rejects.toThrow(`within ${LIMIT_MS} ms`);
    expect(Date.now() - before).toBeGreaterThanOrEqual(LIMIT_MS - EARLY_TIMER_MS);
  });

  test('gives a connection freed before the limit to the one who waits', async () => {
    const { db, pool } = await pooledDatabase();
    await takeAll(pool);
    const waiting = ownConnection(db, LONG_LIMIT_MS);
    await untilPool(() => pool.waitingCount === 1, 'one waiter');
    taken.pop()?.release();
    const client = await waiting;
    taken.push(client);
    expect(await answerOf(client)).toBe(1);
    expect(pool.totalCount).toBe(taken.length);
  });

  test('puts a connection that arrives after the limit back in the pool', async () => {
    const { db, pool } = await pooledDatabase();
    await takeAll(pool);
    await expect(ownConnection(db, LIMIT_MS)).rejects.toThrow(`within ${LIMIT_MS} ms`);
    expect(pool.waitingCount).toBe(1);
    taken.pop()?.release();
    await untilPool(() => pool.waitingCount === 0, 'no waiter');
    const eleventh = await ownConnection(db, LIMIT_MS);
    taken.push(eleventh);
    expect(await answerOf(eleventh)).toBe(1);
    expect(pool.totalCount).toBe(taken.length);
  });

  test('refuses a database made over a single client', async () => {
    const client = new pg.Client(localPoolConfig(testServer.server.port, testServer.password));
    const db = drizzle({ client });
    await expect(ownConnection(db, LIMIT_MS)).rejects.toThrow('not opened over a pool');
  });
});
