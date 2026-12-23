import type { ChildProcess } from 'node:child_process';
import { readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { isProcessAlive, killTree, type TreeRoot } from '@mythori/system/processes/index.ts';
import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { CONNECTION_WAIT_MS, connect } from '../../store/connect.ts';
import { MIGRATIONS_RECORD } from '../../store/migrate.ts';
import { CLOSE_WAIT_MS, openLocalDatabase, openServerDatabase } from '../../store/open.ts';
import { ownConnection } from '../../store/own-connection.ts';
import { hasCluster } from '../../system/cluster.ts';
import { databasePlaces } from '../../system/data-folder.ts';
import { readPostmasterFile } from '../../system/server.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';
import type {
  Database,
  DatabasePlaces,
  OpenDatabase,
  PostgresPrograms,
} from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  NON_LATIN_FOLDER_NAME,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

/**
 * One call of spawn: the program, and the process id and moment of the process it started,
 * whether Node still holds that process, and when Node saw it exit.
 */
interface SpawnCall {
  program: string;
  processId: number | undefined;
  spawnedAtMs: number;
  isRunning(): boolean;
  exitSeenAtMs(): number | null;
}

const spawned = vi.hoisted(() => ({ calls: [] as SpawnCall[] }));
const migration = vi.hoisted(() => ({
  failNext: null as Error | null,
  /** Whether the migration that fails takes a connection first and keeps it, and that connection. */
  keepsConnection: false,
  kept: null as PoolClient | null,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const realSpawn = actual.spawn as (...args: unknown[]) => ChildProcess;
  return {
    ...actual,
    spawn: (...args: unknown[]): ChildProcess => {
      const spawnedAtMs = Date.now();
      const child = realSpawn(...args);
      const isRunning = (): boolean => child.exitCode === null && child.signalCode === null;
      // Attached in the spawn's own turn, so the exit cannot come before the listener.
      let exitSeenAtMs: number | null = null;
      child.once('exit', () => {
        exitSeenAtMs = Date.now();
      });
      spawned.calls.push({
        program: String(args[0]),
        processId: child.pid,
        spawnedAtMs,
        isRunning,
        exitSeenAtMs: () => exitSeenAtMs,
      });
      return child;
    },
  };
});

vi.mock('../../store/migrate.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/migrate.ts')>();
  return {
    ...actual,
    applyMigrations: async (...args: Parameters<typeof actual.applyMigrations>): Promise<void> => {
      const failure = migration.failNext;
      if (failure !== null) {
        migration.failNext = null;
        if (migration.keepsConnection) {
          migration.kept = await args[0].connect();
        }
        throw failure;
      }
      await actual.applyMigrations(...args);
    },
  };
});

const RECOVERY_LINE = 'automatic recovery in progress';
const SHUT_DOWN_LINE = 'database system was shut down at';
const SECRET = 'sEcReT-Pa55-w0rd';
const ASCII_DATABASE = 'ascii_text';
/** A Node timer makes the close's wait: it can fire this early by performance.now(), its clock. */
const EARLY_TIMER_MS = 5;
/** How long a test waits for a session to leave the server, and how often it looks. */
const SESSION_LEAVES_MS = 10_000;
const SESSION_POLL_MS = 20;

let programs: PostgresPrograms;
let places: DatabasePlaces;
let dataFolder: string;
const opened: OpenDatabase[] = [];

async function open(logs: string[] = []): Promise<OpenDatabase> {
  const onLog = (text: string): void => {
    logs.push(text);
  };
  const database = await openLocalDatabase({ dataFolder, onLog });
  opened.push(database);
  return database;
}

async function textOf(database: OpenDatabase, text: string): Promise<unknown> {
  const result = await database.db.execute(sql`select ${text}::text as text`);
  return result.rows[0]?.text;
}

/** How long a caller of the database's pool waits for a connection, as the pool holds it. */
function connectionWaitOf(database: OpenDatabase): number | undefined {
  return (database.db as Database & { $client: Pool }).$client.options.connectionTimeoutMillis;
}

async function keptIds(database: OpenDatabase): Promise<number[]> {
  const result = await database.db.execute(sql`select id from kept order by id`);
  return result.rows.map((row) => Number(row.id));
}

function postgresSpawns(): SpawnCall[] {
  return spawned.calls.filter((call) => call.program === programs.postgres);
}

/** The server this test's last open started, as spawn saw it a moment ago. */
function lastServer(): TreeRoot {
  const call = postgresSpawns().at(-1);
  if (call?.processId === undefined) {
    throw new Error('no postgres process was started');
  }
  return {
    processId: call.processId,
    spawnedAtMs: call.spawnedAtMs,
    isRunning: call.isRunning,
    exitSeenAtMs: call.exitSeenAtMs,
  };
}

beforeAll(async () => {
  programs = await postgresPrograms();
  dataFolder = await temporaryDataFolder();
  places = databasePlaces(dataFolder);
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  await Promise.allSettled(opened.map((database) => database.close()));
  await removeTemporaryDataFolders();
}, DATABASE_TEST_TIMEOUT_MS);

describe('openLocalDatabase, as one story in one data folder', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, () => {
  let first: OpenDatabase;
  let firstServer: TreeRoot;

  test('creates the cluster on the first open, and answers', async () => {
    expect(await hasCluster(places)).toBe(false);
    first = await open();
    firstServer = lastServer();
    expect(await hasCluster(places)).toBe(true);
    expect(await textOf(first, NON_LATIN_FOLDER_NAME)).toBe(NON_LATIN_FOLDER_NAME);
    expect(connectionWaitOf(first)).toBe(CONNECTION_WAIT_MS);
    const bookkeeping = await first.db.execute(
      sql`select to_regclass(${MIGRATIONS_RECORD}) as found`,
    );
    expect(bookkeeping.rows[0]?.found).not.toBeNull();
    await first.db.execute(sql`create table kept (id integer primary key)`);
    await first.db.execute(sql`insert into kept values (1)`);
  });

  test('refuses a second open of the same folder, and the first goes on', async () => {
    await expect(open()).rejects.toThrow('postmaster.pid');
    expect(await textOf(first, 'still')).toBe('still');
    const file = await readPostmasterFile(places.clusterFolder);
    expect(file?.processId).toBe(firstServer.processId);
  });

  test('a killed server fails its queries and its close, and a close runs once', async () => {
    await killTree(firstServer);
    await expect(first.db.execute(sql`select 1`)).rejects.toThrow();
    const closing = first.close();
    await expect(closing).rejects.toThrow('had already exited');
    expect(first.close()).toBe(closing);
  });

  test('opens again after the kill, recovers, and keeps the committed row', async () => {
    const logs: string[] = [];
    const again = await open(logs);
    expect(await keptIds(again)).toEqual([1]);
    expect(logs.join('')).toContain(RECOVERY_LINE);
    await again.close();
  });

  test('a close stops the server in order, and the next open needs no recovery', async () => {
    expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
    const logs: string[] = [];
    const again = await open(logs);
    const log = logs.join('');
    expect(log).toContain(SHUT_DOWN_LINE);
    expect(log).not.toContain(RECOVERY_LINE);
    expect(await keptIds(again)).toEqual([1]);
    await again.close();
    expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
  });

  test('a migration that fails is the error of the open, and stops the server in order', async () => {
    const failure = new Error('a migration failed on purpose');
    migration.failNext = failure;
    await expect(open()).rejects.toBe(failure);
    expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
    const logs: string[] = [];
    const again = await open(logs);
    expect(logs.join('')).not.toContain(RECOVERY_LINE);
    await again.close();
  });

  test('a failed open whose connection is still taken ends by its limit, and stops the server', async () => {
    migration.failNext = new Error('a migration failed on purpose');
    migration.keepsConnection = true;
    try {
      await expect(open()).rejects.toThrow(
        /^a migration failed on purpose; and .*: 1 still taken, 0 being opened$/,
      );
      expect(lastServer().isRunning()).toBe(false);
      expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
    } finally {
      migration.keepsConnection = false;
      migration.kept?.release(true);
    }
  });

  test('a wrong password fails the open, and leaves no server', async () => {
    const password = await readFile(places.passwordFile, 'utf8');
    await writeFile(places.passwordFile, 'a-wrong-password');
    try {
      await expect(open()).rejects.toThrow('did not answer');
      expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
    } finally {
      await writeFile(places.passwordFile, password);
    }
  });

  test('a password that cannot be read fails the open before any server starts', async () => {
    const aside = `${places.passwordFile}.aside`;
    const startsBefore = postgresSpawns().length;
    await rename(places.passwordFile, aside);
    try {
      await expect(open()).rejects.toThrow('could not read the database password');
      expect(postgresSpawns()).toHaveLength(startsBefore);
    } finally {
      await rename(aside, places.passwordFile);
    }
  });

  test('a close with a connection still taken ends by its limit, and stops the server in order', async () => {
    const database = await open();
    const server = lastServer();
    const held = await ownConnection(database.db);
    try {
      const before = performance.now();
      const closing = database.close();
      await expect(closing).rejects.toThrow(/: 1 still taken, 0 being opened$/);
      expect(performance.now() - before).toBeGreaterThanOrEqual(CLOSE_WAIT_MS - EARLY_TIMER_MS);
      expect(server.isRunning()).toBe(false);
      expect(isProcessAlive(server.processId)).toBe(false);
      expect(await readPostmasterFile(places.clusterFolder)).toBeNull();
      expect(database.close()).toBe(closing);
    } finally {
      held.release(true);
    }
    const logs: string[] = [];
    const again = await open(logs);
    const log = logs.join('');
    expect(log).toContain(SHUT_DOWN_LINE);
    expect(log).not.toContain(RECOVERY_LINE);
    await again.close();
  });

  // The last of the story: the killed server leaves the cluster to recover at its next start.
  test('a close past its limit whose server had already exited names both reasons', async () => {
    const database = await open();
    const held = await ownConnection(database.db);
    try {
      await killTree(lastServer());
      const closing = database.close();
      await expect(closing).rejects.toThrow(
        /: 1 still taken, 0 being opened; and the database server \(process \d+\) had already exited$/,
      );
      await expect(closing).rejects.toHaveProperty(
        'cause.message',
        `the database's connections were not all closed in ${CLOSE_WAIT_MS} ms: 1 still taken, 0 being opened`,
      );
    } finally {
      held.release(true);
    }
  });
});

test('openLocalDatabase refuses a database behind a link whose disk is away, and keeps its password', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, async () => {
  const linkedFolder = await temporaryDataFolder();
  const { clusterFolder, passwordFile } = databasePlaces(linkedFolder);
  await symlink(join(linkedFolder, 'away'), clusterFolder, 'junction');
  await writeFile(passwordFile, SECRET);
  const opening = openLocalDatabase({ dataFolder: linkedFolder, onLog: () => {} });
  await expect(opening).rejects.toThrow(`this folder exists: ${clusterFolder}`);
  expect(await readFile(passwordFile, 'utf8')).toBe(SECRET);
  expect((await readdir(linkedFolder)).sort()).toEqual(['pg', 'pg-password']);
});

describe('openServerDatabase', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let testServer: TestServer;

  beforeAll(async () => {
    testServer = await startTestServer();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await testServer?.stop();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function bookkeepingRows(connectionString: string): Promise<number> {
    const pool = await connect({ connectionString }, () => {});
    try {
      const result = await pool.query(`select count(*)::int as rows from ${MIGRATIONS_RECORD}`);
      return Number(result.rows[0].rows);
    } finally {
      await pool.end();
    }
  }

  async function hasMigrationRecord(connectionString: string): Promise<boolean> {
    const pool = await connect({ connectionString }, () => {});
    try {
      const result = await pool.query('select to_regclass($1) as found', [MIGRATIONS_RECORD]);
      return result.rows[0].found !== null;
    } finally {
      await pool.end();
    }
  }

  async function sessionOf(client: PoolClient): Promise<number> {
    const result = await client.query('select pg_backend_pid() as pid');
    return Number(result.rows[0].pid);
  }

  async function isSessionListed(watcher: Pool, session: number): Promise<boolean> {
    const result = await watcher.query(
      'select count(*)::int as sessions from pg_stat_activity where pid = $1',
      [session],
    );
    return result.rows[0].sessions > 0;
  }

  /** Waits until the server lists no session with this process id, and fails past its own limit. */
  async function untilSessionLeaves(watcher: Pool, session: number): Promise<void> {
    const deadline = Date.now() + SESSION_LEAVES_MS;
    while (await isSessionListed(watcher, session)) {
      if (Date.now() > deadline) {
        throw new Error(
          `waited ${SESSION_LEAVES_MS} ms for the session ${session} to leave the server, and it is still listed`,
        );
      }
      await delay(SESSION_POLL_MS);
    }
  }

  test('opens a server database by its string, and starts no program', async () => {
    const connectionString = await testServer.newDatabase();
    const spawnsBefore = spawned.calls.length;
    const database = await openServerDatabase(connectionString, () => {});
    const result = await database.db.execute(
      sql`select 1 as one, to_regclass(${MIGRATIONS_RECORD}) as found`,
    );
    expect(result.rows[0]?.one).toBe(1);
    expect(result.rows[0]?.found).not.toBeNull();
    expect(connectionWaitOf(database)).toBe(CONNECTION_WAIT_MS);
    await database.close();
    expect(spawned.calls).toHaveLength(spawnsBefore);
  });

  test('a close leaves the server running, and a second open changes no bookkeeping', async () => {
    const connectionString = await testServer.newDatabase();
    await (await openServerDatabase(connectionString, () => {})).close();
    expect(testServer.server.isRunning()).toBe(true);
    const rowsBefore = await bookkeepingRows(connectionString);
    await (await openServerDatabase(connectionString, () => {})).close();
    expect(await bookkeepingRows(connectionString)).toBe(rowsBefore);
  });

  test('refuses a database that does not hold text as UTF-8, before it migrates', async () => {
    const admin = await connect({ connectionString: testServer.connectionString() }, () => {});
    try {
      await admin.query(
        `create database ${ASCII_DATABASE} encoding 'SQL_ASCII' locale 'C' template template0`,
      );
    } finally {
      await admin.end();
    }
    const connectionString = testServer.connectionString(ASCII_DATABASE);
    await expect(openServerDatabase(connectionString, () => {})).rejects.toThrow(
      "the database's encoding is SQL_ASCII, and the program needs UTF8",
    );
    expect(await hasMigrationRecord(connectionString)).toBe(false);
  });

  test('refuses a blank string', async () => {
    await expect(openServerDatabase('   ', () => {})).rejects.toThrow('connection string is empty');
  });

  test('keeps a wrong password of the string out of its error', async () => {
    const connectionString = `postgres://postgres:${SECRET}@127.0.0.1:${testServer.server.port}/postgres`;
    const error = await openServerDatabase(connectionString, () => {}).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: Number.POSITIVE_INFINITY })).not.toContain(SECRET);
  });

  test('a close with a connection still taken ends by its limit, and the connection stays with its holder', async () => {
    const database = await openServerDatabase(await testServer.newDatabase(), () => {});
    const watcher = await connect({ connectionString: testServer.connectionString() }, () => {});
    const held = await ownConnection(database.db);
    let isGivenBack = false;
    try {
      const session = await sessionOf(held);
      const before = performance.now();
      await expect(database.close()).rejects.toThrow(/: 1 still taken, 0 being opened$/);
      expect(performance.now() - before).toBeGreaterThanOrEqual(CLOSE_WAIT_MS - EARLY_TIMER_MS);
      expect(testServer.server.isRunning()).toBe(true);
      const answer = await held.query('select 1 as one');
      expect(answer.rows[0].one).toBe(1);
      held.release();
      isGivenBack = true;
      await untilSessionLeaves(watcher, session);
    } finally {
      if (!isGivenBack) {
        held.release();
      }
      await watcher.end();
    }
  });
});
