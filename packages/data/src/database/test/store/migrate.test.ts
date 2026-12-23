import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { connect } from '../../store/connect.ts';
import {
  applyMigrations,
  MIGRATIONS_FOLDER,
  MIGRATIONS_LOCK_KEY,
  MIGRATIONS_RECORD,
  pendingMigrations,
} from '../../store/migrate.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

const FIXTURES = fileURLToPath(new URL('../fixtures/migrations/', import.meta.url));
const NONE = join(FIXTURES, 'none');
const FIRST_STEP_ONLY = join(FIXTURES, 'first-step-only');
const TWO_STEPS = join(FIXTURES, 'two-steps');
const BROKEN_SECOND = join(FIXTURES, 'broken-second');
const MISSING_FILE = join(FIXTURES, 'missing-file');
const WAITING_LINE = 'waiting for another program to finish';
const POLL_MS = 20;
// The run says it waits right after its first try for the lock; the deadline ends a wait for a
// line that never comes while the test still holds the lock, well inside the test's own timeout.
const WAITING_LINE_DEADLINE_MS = 30_000;
const PROGRAMS_AT_ONCE = 4;
// Where another drizzle program keeps its record by drizzle's defaults, with a moment newer
// than every fixture migration.
const FOREIGN_RECORD = 'drizzle.__drizzle_migrations';
const FOREIGN_MOMENT = 3000;
// Short, because the record's lock is held for as long as the count waits: no answer can come.
const SHORT_READ_LIMIT_MS = 300;

let testServer: TestServer;
const pools: Pool[] = [];

async function poolOn(connectionString: string): Promise<Pool> {
  const pool = await connect({ connectionString }, () => {});
  pools.push(pool);
  return pool;
}

async function newDatabase(): Promise<Pool> {
  return poolOn(await testServer.newDatabase());
}

async function apply(pool: Pool, folder: string, logs: string[] = []): Promise<void> {
  await applyMigrations(pool, folder, (text) => {
    logs.push(text);
  });
}

async function appliedMoments(pool: Pool): Promise<number[]> {
  const result = await pool.query(
    `select created_at from ${MIGRATIONS_RECORD} order by created_at`,
  );
  return result.rows.map((row) => Number(row.created_at));
}

async function noteIds(pool: Pool): Promise<number[]> {
  const result = await pool.query('select id from notes order by id');
  return result.rows.map((row) => Number(row.id));
}

async function tableExists(pool: Pool, name: string): Promise<boolean> {
  const result = await pool.query('select to_regclass($1) as found', [name]);
  return result.rows[0].found !== null;
}

async function advisoryLocks(pool: Pool): Promise<number> {
  const result = await pool.query(
    "select count(*)::int as locks from pg_locks where locktype = 'advisory'",
  );
  return Number(result.rows[0].locks);
}

beforeAll(async () => {
  testServer = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterEach(async () => {
  for (const pool of pools.splice(0)) {
    await pool.end();
  }
});

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(() => testServer?.stop());
}, DATABASE_TEST_TIMEOUT_MS);

describe('applyMigrations', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('an empty journal leaves only the bookkeeping table, with no row', async () => {
    const pool = await newDatabase();
    await apply(pool, NONE);
    expect(await tableExists(pool, MIGRATIONS_RECORD)).toBe(true);
    expect(await appliedMoments(pool)).toEqual([]);
  });

  test('applies two steps to an empty database', async () => {
    const pool = await newDatabase();
    await apply(pool, TWO_STEPS);
    expect(await noteIds(pool)).toEqual([1, 2]);
    expect(await appliedMoments(pool)).toEqual([1000, 2000]);
  });

  test('a second run changes nothing', async () => {
    const pool = await newDatabase();
    await apply(pool, TWO_STEPS);
    await apply(pool, TWO_STEPS);
    expect(await noteIds(pool)).toEqual([1, 2]);
    expect(await appliedMoments(pool)).toEqual([1000, 2000]);
  });

  test('a later folder applies only the step the database lacks', async () => {
    const pool = await newDatabase();
    await apply(pool, FIRST_STEP_ONLY);
    expect(await noteIds(pool)).toEqual([1]);
    await apply(pool, TWO_STEPS);
    expect(await noteIds(pool)).toEqual([1, 2]);
    expect(await appliedMoments(pool)).toEqual([1000, 2000]);
  });

  test('a step that fails rolls the whole run back, and names its reason and statement', async () => {
    const pool = await newDatabase();
    const applying = apply(pool, BROKEN_SECOND);
    // The database's own words, then the failed statement, which names the table; the values
    // drizzle gave to it stay out of the text.
    await expect(applying).rejects.toThrow('relation "nowhere" does not exist');
    await expect(applying).rejects.toThrow('INSERT INTO "nowhere" VALUES (2);');
    await expect(applying).rejects.toHaveProperty(
      'message',
      expect.not.stringContaining('params:'),
    );
    await expect(applying).rejects.toThrow('does not exist; the statement: ');
    expect(await tableExists(pool, 'notes')).toBe(false);
    expect(await appliedMoments(pool)).toEqual([]);
    await apply(pool, TWO_STEPS);
    expect(await noteIds(pool)).toEqual([1, 2]);
  });

  test('four programs at once apply each step once, and leave no lock', async () => {
    const connectionString = await testServer.newDatabase();
    const programs: Pool[] = [];
    for (let i = 0; i < PROGRAMS_AT_ONCE; i++) {
      programs.push(await poolOn(connectionString));
    }
    await Promise.all(programs.map((pool) => apply(pool, TWO_STEPS)));
    const pool = await poolOn(connectionString);
    expect(await noteIds(pool)).toEqual([1, 2]);
    expect(await appliedMoments(pool)).toEqual([1000, 2000]);
    // A session's lock goes when its connection has closed on the server's side too.
    while ((await advisoryLocks(pool)) > 0) {
      await delay(POLL_MS);
    }
  });

  test('waits, and says so, while another program holds the lock', async () => {
    const connectionString = await testServer.newDatabase();
    const holder = await (await poolOn(connectionString)).connect();
    const logs: string[] = [];
    let isSettled = false;
    const markSettled = (): void => {
      isSettled = true;
    };
    try {
      await holder.query('select pg_advisory_lock($1)', [MIGRATIONS_LOCK_KEY]);
      const running = apply(await poolOn(connectionString), TWO_STEPS, logs);
      // Watches the run without taking its outcome, which the awaits below report. With no
      // handler from the start, a failure before the loop sees it was also reported as an
      // unhandled rejection (measured).
      running.then(markSettled, markSettled);
      const deadline = performance.now() + WAITING_LINE_DEADLINE_MS;
      while (!logs.join('').includes(WAITING_LINE)) {
        if (isSettled) {
          // A run that failed throws its own reason here.
          await running;
          throw new Error('the run ended without saying it waits for the lock');
        }
        if (performance.now() > deadline) {
          throw new Error(
            `the run did not say within ${WAITING_LINE_DEADLINE_MS} ms that it waits for the lock`,
          );
        }
        await delay(POLL_MS);
      }
      expect(isSettled).toBe(false);
      await holder.query('select pg_advisory_unlock($1)', [MIGRATIONS_LOCK_KEY]);
      await running;
    } finally {
      holder.release(true);
    }
    expect(await appliedMoments(await poolOn(connectionString))).toEqual([1000, 2000]);
  });

  test("applies its steps beside another drizzle program's record, and leaves that record as it is", async () => {
    const pool = await newDatabase();
    await pool.query('create schema drizzle');
    await pool.query(
      `create table ${FOREIGN_RECORD} (id serial primary key, hash text not null, created_at bigint)`,
    );
    await pool.query(`insert into ${FOREIGN_RECORD} (hash, created_at) values ($1, $2)`, [
      'another program',
      FOREIGN_MOMENT,
    ]);
    await apply(pool, TWO_STEPS);
    expect(await noteIds(pool)).toEqual([1, 2]);
    expect(await appliedMoments(pool)).toEqual([1000, 2000]);
    const foreign = await pool.query(`select id, hash, created_at from ${FOREIGN_RECORD}`);
    expect(foreign.rows).toEqual([
      { id: 1, hash: 'another program', created_at: String(FOREIGN_MOMENT) },
    ]);
  });

  test('refuses a database a newer program changed, and leaves its tables as they are', async () => {
    const pool = await newDatabase();
    await apply(pool, TWO_STEPS);
    await expect(apply(pool, FIRST_STEP_ONLY)).rejects.toThrow('newer version');
    expect(await noteIds(pool)).toEqual([1, 2]);
    const more = await pool.query('select more from notes where id = 2');
    expect(more.rows[0].more).toBe('y2');
  });

  test('names the folder when it holds no journal', async () => {
    const pool = await newDatabase();
    const folder = await temporaryDataFolder();
    await expect(apply(pool, folder)).rejects.toThrow(folder);
  });

  test('names the file a journal lists that is not there', async () => {
    const pool = await newDatabase();
    await expect(apply(pool, MISSING_FILE)).rejects.toThrow('0000_first');
  });

  test("reads the program's own migrations without error", async () => {
    expect(readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).length).toBeGreaterThan(0);
    await apply(await newDatabase(), MIGRATIONS_FOLDER);
  });
});

describe('pendingMigrations', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('a database without tables lacks every migration, and still has no table after', async () => {
    const pool = await newDatabase();
    expect(await pendingMigrations(pool, TWO_STEPS)).toBe(2);
    expect(await pendingMigrations(pool, NONE)).toBe(0);
    expect(await tableExists(pool, MIGRATIONS_RECORD)).toBe(false);
    expect(await tableExists(pool, 'notes')).toBe(false);
  });

  test('counts the later steps a database lacks, and applies none', async () => {
    const pool = await newDatabase();
    await apply(pool, NONE);
    expect(await pendingMigrations(pool, TWO_STEPS)).toBe(2);
    await apply(pool, FIRST_STEP_ONLY);
    expect(await pendingMigrations(pool, TWO_STEPS)).toBe(1);
    expect(await noteIds(pool)).toEqual([1]);
    await apply(pool, TWO_STEPS);
    expect(await pendingMigrations(pool, TWO_STEPS)).toBe(0);
  });

  test('refuses a database a newer program changed', async () => {
    const pool = await newDatabase();
    await apply(pool, TWO_STEPS);
    await expect(pendingMigrations(pool, FIRST_STEP_ONLY)).rejects.toThrow('newer version');
    await expect(pendingMigrations(pool, NONE)).rejects.toThrow('newer version');
  });

  test('gives up on a record that does not answer within its limit', async () => {
    const connectionString = await testServer.newDatabase();
    const pool = await poolOn(connectionString);
    await apply(pool, TWO_STEPS);
    const holder = await (await poolOn(connectionString)).connect();
    try {
      await holder.query('begin');
      await holder.query(`lock table ${MIGRATIONS_RECORD} in access exclusive mode`);
      const counting = pendingMigrations(pool, TWO_STEPS, SHORT_READ_LIMIT_MS);
      await expect(counting).rejects.toThrow(
        'could not read which migrations the database has: Query read timeout',
      );
    } finally {
      holder.release(true);
    }
    expect(await pendingMigrations(pool, TWO_STEPS)).toBe(0);
  });
});
