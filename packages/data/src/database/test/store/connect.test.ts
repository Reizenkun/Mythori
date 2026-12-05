import { type AddressInfo, createConnection, createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { CONNECTION_WAIT_MS, connect, endPool, localPoolConfig } from '../../store/connect.ts';
import type { TestServer } from '../../types/test-server.ts';
import { shortenWait } from '../pool-wait.ts';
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
/** A Node timer makes the pool's wait, and it can fire this much early by Date.now(). */
const EARLY_TIMER_MS = 5;
const OPENING_RAN_OUT = 'Connection terminated due to connection timeout';
const POOL_POLL_MS = 10;
/** How long a test waits for the connections it cut to leave the pool. */
const CUT_LEAVES_MS = 5_000;
/** A limit of a pool's end that no test reaches; no other timer of the file is this long. */
const UNREACHED_END_MS = 61_000;

/**
 * A gate before the file's server. While open it passes each connection both ways to the server;
 * once silenced it keeps every new connection and never answers it.
 */
interface Gate {
  port: number;
  /** Every connection accepted from now on is kept and never answered. */
  silence(): void;
  /** Destroys both ends of every connection already passing through. */
  cut(): void;
  /** Every connection already passing stays open and carries nothing more, in either direction. */
  stall(): void;
  /** Destroys every connection and closes the gate. */
  close(): Promise<void>;
}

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

/**
 * A pool of `max` connections to the file's server, or to a gate before it at `port`, under the
 * program's limit.
 */
function connectLimited(max: number, port = testServer.server.port): Promise<Pool> {
  const config = { ...localPoolConfig(port, testServer.password), max };
  return connect(config, () => {});
}

/** The same, ended after the test. */
async function limitedPool(max: number, port?: number): Promise<Pool> {
  const pool = await connectLimited(max, port);
  pools.push(pool);
  return pool;
}

async function openGate(): Promise<Gate> {
  const sockets: Socket[] = [];
  const passing: Socket[] = [];
  let isSilent = false;
  const keep = (socket: Socket): Socket => {
    // A cut or a close reaches the other end as a reset.
    socket.on('error', () => {});
    sockets.push(socket);
    return socket;
  };
  const server = createServer((socket) => {
    keep(socket);
    if (isSilent) {
      return;
    }
    const upstream = keep(createConnection(testServer.server.port, '127.0.0.1'));
    socket.pipe(upstream);
    upstream.pipe(socket);
    passing.push(socket, upstream);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    silence: () => {
      isSilent = true;
    },
    cut: () => {
      for (const socket of passing) {
        socket.destroy();
      }
    },
    stall: () => {
      for (const socket of passing) {
        socket.unpipe();
        socket.pause();
      }
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    },
  };
}

/** Waits until the pool holds no connection, and fails the test past its own deadline. */
async function untilEmpty(pool: Pool): Promise<void> {
  const deadline = Date.now() + CUT_LEAVES_MS;
  while (pool.totalCount > 0) {
    if (Date.now() > deadline) {
      throw new Error(
        `waited ${CUT_LEAVES_MS} ms for the cut connections to leave the pool, and it still holds ${pool.totalCount}`,
      );
    }
    await delay(POOL_POLL_MS);
  }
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
    const pool = await limitedPool(2);
    const held: PoolClient[] = [];
    try {
      (await pool.connect()).release(true);
      await takeAll(pool, held);
      shortenWait(pool, SHORT_WAIT_MS);
      const startedAt = Date.now();
      const waiting = pool.connect();
      await expect(waiting).rejects.toThrow(
        `${ranOutAfter(SHORT_WAIT_MS)}: 2 of 2 taken, 0 idle, 0 being opened`,
      );
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(SHORT_WAIT_MS - EARLY_TIMER_MS);
      await expect(waiting).rejects.toHaveProperty('cause.message', WAIT_RAN_OUT);
    } finally {
      giveBack(held);
    }
  });

  test('is served at once by a connection given back', async () => {
    const pool = await limitedPool(1);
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
      expect(pool.waitingCount).toBe(0);
    } finally {
      giveBack(held);
    }
  });

  test('that ran out leaves the next caller in the queue to be served', async () => {
    const pool = await limitedPool(1);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      shortenWait(pool, LONGER_WAIT_MS);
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
    const pool = await limitedPool(2);
    const db = drizzle({ client: pool });
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      shortenWait(pool, SHORT_WAIT_MS);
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
    const pool = await limitedPool(1);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      shortenWait(pool, SHORT_WAIT_MS);
      await Promise.all([
        expect(pool.connect()).rejects.toThrow(/, 1 more waiting$/),
        expect(pool.connect()).rejects.toThrow(/, 0 more waiting$/),
      ]);
    } finally {
      giveBack(held);
    }
  });

  test('that ran out in an outage counts the connections being opened, not taken', async () => {
    const gate = await openGate();
    try {
      const pool = await limitedPool(2, gate.port);
      gate.silence();
      gate.cut();
      await untilEmpty(pool);
      shortenWait(pool, SHORT_WAIT_MS);
      const reason = new RegExp(
        `^${ranOutAfter(SHORT_WAIT_MS)}: 0 of 2 taken, 0 idle, [12] being opened, 0 more waiting$`,
      );
      await Promise.all([
        expect(pool.connect()).rejects.toHaveProperty('message', OPENING_RAN_OUT),
        expect(pool.connect()).rejects.toHaveProperty('message', OPENING_RAN_OUT),
        expect(pool.connect()).rejects.toThrow(reason),
      ]);
    } finally {
      await gate.close();
    }
  });

  test('that ran out tells a connection being opened from one taken', async () => {
    const gate = await openGate();
    const held: PoolClient[] = [];
    try {
      const pool = await limitedPool(2, gate.port);
      held.push(await pool.connect());
      gate.silence();
      shortenWait(pool, SHORT_WAIT_MS);
      await Promise.all([
        expect(pool.connect()).rejects.toHaveProperty('message', OPENING_RAN_OUT),
        expect(pool.connect()).rejects.toThrow(
          /: 1 of 2 taken, 0 idle, 1 being opened, 0 more waiting$/,
        ),
      ]);
    } finally {
      giveBack(held);
      await gate.close();
    }
  });

  test('that ran out while the pool closes says so, and pg refuses a later caller', async () => {
    // The test ends this pool itself: a second end after the test would reject.
    const pool = await connectLimited(1);
    const held: PoolClient[] = [];
    let ending: Promise<void> | undefined;
    try {
      held.push(await pool.connect());
      shortenWait(pool, SHORT_WAIT_MS);
      const waiting = pool.connect();
      ending = pool.end();
      await expect(waiting).rejects.toThrow(
        `${ranOutAfter(SHORT_WAIT_MS)}: 1 of 1 taken, 0 idle, 0 being opened, 0 more waiting, the pool is closing`,
      );
      await expect(pool.connect()).rejects.toThrow(
        /^Cannot use a pool after calling end on the pool$/,
      );
    } finally {
      giveBack(held);
      await (ending ?? pool.end());
    }
  });

  test('has the program limit unless the config names one, whatever the string asks', async () => {
    const local = localPoolConfig(testServer.server.port, testServer.password);
    const configs: PoolConfig[] = [
      local,
      { ...local, connectionTimeoutMillis: undefined },
      { ...local, connectionTimeoutMillis: 0 },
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

// Each test ends its pool itself: a second end after the test would reject.
describe('endPool', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('rejects after its wait with the count of the connections still taken', async () => {
    const pool = await connectLimited(2);
    const held: PoolClient[] = [];
    try {
      await takeAll(pool, held);
      const startedAt = Date.now();
      await expect(endPool(pool, SHORT_WAIT_MS)).rejects.toThrow(
        /^the database's connections were not all closed in 300 ms: 2 still taken, 0 being opened$/,
      );
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(SHORT_WAIT_MS - EARLY_TIMER_MS);
      giveBack(held);
      expect(pool.totalCount).toBe(0);
    } finally {
      giveBack(held);
    }
  });

  test('ends when the connection taken is given back during its wait', async () => {
    const pool = await connectLimited(1);
    const taken = await pool.connect();
    const ending = endPool(pool, UNREACHED_END_MS);
    taken.release();
    await expect(ending).resolves.toBeUndefined();
  });

  test('with nothing taken ends and clears its timer', async () => {
    const pool = await connectLimited(1);
    const setTimer = vi.spyOn(globalThis, 'setTimeout');
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
    try {
      await endPool(pool, UNREACHED_END_MS);
      const limitAt = setTimer.mock.calls.findIndex((call) => call[1] === UNREACHED_END_MS);
      expect(limitAt).not.toBe(-1);
      expect(clearTimer).toHaveBeenCalledWith(setTimer.mock.results[limitAt]?.value);
    } finally {
      setTimer.mockRestore();
      clearTimer.mockRestore();
    }
  });

  test('counts a connection still being opened behind a silent gate', async () => {
    const gate = await openGate();
    let refusedAtClose: Promise<void> | undefined;
    try {
      const pool = await connectLimited(2, gate.port);
      (await pool.connect()).release(true);
      gate.silence();
      refusedAtClose = expect(pool.connect()).rejects.toThrow();
      expect(pool.totalCount).toBe(1);
      await expect(endPool(pool, SHORT_WAIT_MS)).rejects.toThrow(
        /: 0 still taken, 1 being opened$/,
      );
    } finally {
      await gate.close();
    }
    await refusedAtClose;
  });

  test('says when a connection given back is still being closed', async () => {
    const gate = await openGate();
    try {
      const pool = await connectLimited(2, gate.port);
      const taken = await pool.connect();
      await taken.query('select 1');
      gate.stall();
      const ending = endPool(pool, SHORT_WAIT_MS);
      taken.release();
      await expect(ending).rejects.toThrow(
        /: 0 still taken, 0 being opened; a connection given back was still being closed$/,
      );
    } finally {
      await gate.close();
    }
  });

  test('refuses a pool the database part did not open, before it ends it', async () => {
    const pool = new pg.Pool(localPoolConfig(testServer.server.port, testServer.password));
    try {
      await expect(endPool(pool, UNREACHED_END_MS)).rejects.toThrow(
        'the pool keeps no count of its connections',
      );
      expect(pool.ending).toBe(false);
    } finally {
      await pool.end();
    }
  });

  test("keeps pg's reason for a second end", async () => {
    const pool = await connectLimited(1);
    await expect(endPool(pool, UNREACHED_END_MS)).resolves.toBeUndefined();
    await expect(endPool(pool, UNREACHED_END_MS)).rejects.toThrow(
      /^Called end on pool more than once$/,
    );
  });
});
