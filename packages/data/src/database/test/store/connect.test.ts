import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { connect, localPoolConfig } from '../../store/connect.ts';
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
