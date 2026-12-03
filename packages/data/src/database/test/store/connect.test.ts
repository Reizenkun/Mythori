import { type AddressInfo, createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { CONNECTION_WAIT_MS, connect, localPoolConfig } from '../../store/connect.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  NON_LATIN_FOLDER_NAME,
  removeTemporaryDataFolders,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

const LOST_LINE = 'the database connection was lost';
const LOG_POLL_MS = 20;
const SECRET = 'sEcReT-Pa55-w0rd';
const NOTHING_LISTENS_PORT = 1;
const WAIT_RAN_OUT = 'timeout exceeded when trying to connect';
const SHORT_WAIT_MS = 300;
const LONGER_WAIT_MS = 600;
/** Past the longer wait: a client served before it ran out must still be the caller's. */
const PAST_LONGER_WAIT_MS = 700;
/** A Node timer makes the pool's wait, and it can fire this much early by Date.now(). */
const EARLY_TIMER_MS = 5;

let testServer: TestServer;
const pools: Pool[] = [];

async function connectLocal(logs: string[] = [], password = testServer.password): Promise<Pool> {
  const onLog = (text: string): void => {
    logs.push(text);
  };
  const pool = await connect(localPoolConfig(testServer.server.port, password), onLog);
  pools.push(pool);
  return pool;
}

async function backendOf(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    const result = await client.query('select pg_backend_pid() as pid');
    return Number(result.rows[0].pid);
  } finally {
    client.release();
  }
}

async function backendOfClient(client: PoolClient): Promise<number> {
  const result = await client.query('select pg_backend_pid() as pid');
  return Number(result.rows[0].pid);
}

/** How a wait of `waitMs` for a connection that ran out begins its reason. */
function ranOutAfter(waitMs: number): string {
  return `no connection to the database came free in ${waitMs} ms`;
}

/** A pool of `max` connections to the file's server whose callers wait at most `waitMs`. */
function connectLimited(max: number, waitMs: number): Promise<Pool> {
  const config = { ...localPoolConfig(testServer.server.port, testServer.password), max };
  return connect({ ...config, connectionTimeoutMillis: waitMs }, () => {});
}

/** The same, ended after the test. */
async function limitedPool(max: number, waitMs: number): Promise<Pool> {
  const pool = await connectLimited(max, waitMs);
  pools.push(pool);
  return pool;
}

/** Takes a connection through the pool's callback form. */
function takeByCallback(pool: Pool): Promise<PoolClient> {
  return new Promise((resolve, reject) => {
    pool.connect((error, client) => {
      if (client === undefined) {
        reject(error);
      } else {
        resolve(client);
      }
    });
  });
}

/** Takes every connection of the pool into `held`, so that the next caller has to wait. */
async function takeAll(pool: Pool, held: PoolClient[]): Promise<void> {
  while (held.length < pool.options.max) {
    held.push(await pool.connect());
  }
}

/** Gives back every client of `held` and empties it, so that a second call gives back nothing. */
function giveBack(held: PoolClient[]): void {
  for (const client of held.splice(0)) {
    client.release();
  }
}

async function terminate(processId: number): Promise<void> {
  const admin = await connectLocal();
  await admin.query('select pg_terminate_backend($1)', [processId]);
}

async function waitForLine(logs: readonly string[], line: string): Promise<void> {
  while (!logs.join('').includes(line)) {
    await delay(LOG_POLL_MS);
  }
}

beforeAll(async () => {
  testServer = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const pool of pools.splice(0)) {
    await pool.end();
  }
});

afterAll(async () => {
  await testServer?.stop();
  await removeTemporaryDataFolders();
}, DATABASE_TEST_TIMEOUT_MS);

describe('connect', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('answers, and gives letters of three scripts back unchanged', async () => {
    const pool = await connectLocal();
    const result = await pool.query('select $1::text as text', [NON_LATIN_FOLDER_NAME]);
    expect(result.rows[0].text).toBe(NON_LATIN_FOLDER_NAME);
  });

  test('keeps the local connection whatever the PG variables of the environment say', async () => {
    const environment: Record<string, string> = {
      PGSSLMODE: 'require',
      PGSSLNEGOTIATION: 'direct',
      PGOPTIONS: '-c default_transaction_read_only=on',
      PGUSER: 'nobody',
      PGPASSWORD: 'wrong',
      PGDATABASE: 'none',
      PGPORT: '1',
      PGHOST: 'example.invalid',
      PGCLIENT_ENCODING: 'LATIN1',
      PGAPPNAME: 'another',
    };
    for (const [name, value] of Object.entries(environment)) {
      vi.stubEnv(name, value);
    }
    const pool = await connectLocal();
    const result = await pool.query(
      `select current_user as user, current_database() as database,
        current_setting('client_encoding') as encoding,
        current_setting('default_transaction_read_only') as read_only,
        current_setting('application_name') as application`,
    );
    expect(result.rows[0]).toEqual({
      user: 'postgres',
      database: 'postgres',
      encoding: 'UTF8',
      read_only: 'off',
      application: 'mythori',
    });
  });

  test('rejects a wrong password with the reason PostgreSQL gives', async () => {
    const connecting = connectLocal([], SECRET);
    await expect(connecting).rejects.toThrow('did not answer');
    await expect(connecting).rejects.toThrow('password authentication failed');
  });

  test('names the refusal when nothing listens, by address or by a name with several', async () => {
    for (const host of ['127.0.0.1', 'localhost']) {
      const config = { ...localPoolConfig(NOTHING_LISTENS_PORT, SECRET), host };
      const connecting = connect(config, () => {});
      await expect(connecting).rejects.toThrow('ECONNREFUSED');
      await expect(connecting).rejects.toThrow(/did not answer: \S/);
    }
  });

  test('keeps a secret of a malformed string or a wrong password out of its error', async () => {
    const malformed = `postgres://user:${SECRET}@host:notaport/db`;
    const errors: unknown[] = [];
    await connect({ connectionString: malformed }, () => {}).catch((error: unknown) => {
      errors.push(error);
    });
    await connectLocal([], SECRET).catch((error: unknown) => {
      errors.push(error);
    });
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(inspect(error, { depth: Number.POSITIVE_INFINITY })).not.toContain(SECRET);
    }
  });

  test('says when an idle connection of the pool is lost', async () => {
    const logs: string[] = [];
    const pool = await connectLocal(logs);
    await terminate(await backendOf(pool));
    await waitForLine(logs, LOST_LINE);
  });

  test('says when a connection taken from the pool is lost inside a transaction', async () => {
    const logs: string[] = [];
    const pool = await connectLocal(logs);
    const client = await pool.connect();
    try {
      const result = await client.query('select pg_backend_pid() as pid');
      await client.query('begin');
      await terminate(Number(result.rows[0].pid));
      await waitForLine(logs, LOST_LINE);
      await expect(client.query('select 1')).rejects.toThrow();
    } finally {
      client.release(true);
    }
  });
});

describe('a wait for a connection of the pool', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('ends by the limit when every connection stays taken, and says what the pool held', async () => {
    const pool = await limitedPool(2, SHORT_WAIT_MS);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      const startedAt = Date.now();
      const waiting = pool.connect();
      await expect(waiting).rejects.toThrow(`${ranOutAfter(SHORT_WAIT_MS)}: 2 of 2 open, 0 idle`);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(SHORT_WAIT_MS - EARLY_TIMER_MS);
      await expect(waiting).rejects.toHaveProperty('cause.message', WAIT_RAN_OUT);
    } finally {
      giveBack(held);
    }
  });

  test('is served at once by a connection given back, and the limit no longer touches it', async () => {
    const pool = await limitedPool(1, LONGER_WAIT_MS);
    const taken = await pool.connect();
    const held = [taken];
    try {
      const backend = await backendOfClient(taken);
      const waiting = pool.connect();
      expect(pool.waitingCount).toBe(1);
      giveBack(held);
      const served = await waiting;
      held.push(served);
      expect(await backendOfClient(served)).toBe(backend);
      await delay(PAST_LONGER_WAIT_MS);
      expect(await backendOfClient(served)).toBe(backend);
      expect(pool.waitingCount).toBe(0);
    } finally {
      giveBack(held);
    }
  });

  test('that ran out leaves the next caller in the queue to be served', async () => {
    const pool = await limitedPool(1, LONGER_WAIT_MS);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      const first = pool.connect();
      await delay(SHORT_WAIT_MS);
      const second = pool.connect();
      await expect(first).rejects.toThrow(ranOutAfter(LONGER_WAIT_MS));
      giveBack(held);
      const served = await second;
      held.push(served);
      const result = await served.query('select 1 as one');
      expect(result.rows[0].one).toBe(1);
      giveBack(held);
      expect(pool.idleCount).toBe(1);
      expect(pool.waitingCount).toBe(0);
    } finally {
      giveBack(held);
    }
  });

  test('says what the pool held by every other way a connection is taken', async () => {
    const pool = await limitedPool(2, SHORT_WAIT_MS);
    const db = drizzle({ client: pool });
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      const ranOut = ranOutAfter(SHORT_WAIT_MS);
      await expect(pool.query('select 1')).rejects.toThrow(ranOut);
      await expect(db.transaction(async () => {})).rejects.toThrow(ranOut);
      await expect(takeByCallback(pool)).rejects.toThrow(ranOut);
      await expect(db.execute(sql`select 1`)).rejects.toHaveProperty(
        'cause.message',
        expect.stringContaining(ranOut),
      );
    } finally {
      giveBack(held);
    }
  });

  test('that ran out counts the callers still waiting behind it', async () => {
    const pool = await limitedPool(1, SHORT_WAIT_MS);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      await Promise.all([
        expect(pool.connect()).rejects.toThrow(/, 1 more waiting$/),
        expect(pool.connect()).rejects.toThrow(/, 0 more waiting$/),
      ]);
    } finally {
      giveBack(held);
    }
  });

  test('that ran out while the pool closes says so, and pg refuses a later caller', async () => {
    // The test ends this pool itself: a second end after the test would reject.
    const pool = await connectLimited(1, SHORT_WAIT_MS);
    const held = [await pool.connect()];
    const waiting = pool.connect();
    const ending = pool.end();
    try {
      await expect(waiting).rejects.toThrow(
        `${ranOutAfter(SHORT_WAIT_MS)}: 1 of 1 open, 0 idle, 0 more waiting, the pool is closing`,
      );
      await expect(pool.connect()).rejects.toThrow(
        /^Cannot use a pool after calling end on the pool$/,
      );
    } finally {
      giveBack(held);
      await ending;
    }
  });

  test('has the program limit unless the config names one, whatever the string asks', async () => {
    const local = localPoolConfig(testServer.server.port, testServer.password);
    const configs: PoolConfig[] = [
      local,
      { ...local, connectionTimeoutMillis: undefined },
      { connectionString: `${testServer.connectionString()}?connect_timeout=1` },
    ];
    for (const config of configs) {
      const pool = await connect(config, () => {});
      pools.push(pool);
      expect(pool.options.connectionTimeoutMillis).toBe(CONNECTION_WAIT_MS);
      const result = await pool.query('select 1 as one');
      expect(result.rows[0].one).toBe(1);
    }
  });

  test('ends by the limit when a new connection is never answered', async () => {
    const sockets: Socket[] = [];
    const silent = createServer((socket) => {
      sockets.push(socket);
      // pg cuts the connection at its limit, which may reach this side as a reset.
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => {
      silent.listen(0, '127.0.0.1', resolve);
    });
    try {
      const { port } = silent.address() as AddressInfo;
      const config = { ...localPoolConfig(port, SECRET), connectionTimeoutMillis: SHORT_WAIT_MS };
      const startedAt = Date.now();
      await expect(connect(config, () => {})).rejects.toThrow(
        'the database did not answer: Connection terminated due to connection timeout',
      );
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(SHORT_WAIT_MS - EARLY_TIMER_MS);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve, reject) => {
        silent.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });
});
