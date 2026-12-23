import { fileURLToPath } from 'node:url';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool, PoolClient, QueryConfig, QueryResult } from 'pg';
import { reasonOf } from '../../errors/index.ts';
import type { LogSink } from '../types/database.ts';

/** The program's own migrations, which come with it. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../migrations', import.meta.url));

/**
 * The advisory lock under which a program brings the tables up to date. Measured: of four
 * programs migrating one database at once without it, two failed.
 */
export const MIGRATIONS_LOCK_KEY = '7033906111210164';

/**
 * The schema of the program's record of applied migrations. drizzle's default schema is shared by
 * every program that uses drizzle, and drizzle applies only the migrations newer than the newest
 * row of its record: another program's row there would make this one skip its own. The name is
 * one no role takes: PostgreSQL's default search_path begins with a schema named as the role, so
 * a schema named as the program's own role would take every table that later migrations create
 * without naming a schema.
 */
export const MIGRATIONS_SCHEMA = 'mythori_migrations';
const MIGRATIONS_TABLE = '__drizzle_migrations';
/** The record of applied migrations, as SQL names it. */
export const MIGRATIONS_RECORD = `${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`;

const NEWEST_APPLIED = `select max(created_at) as newest from ${MIGRATIONS_RECORD}`;

/** How long each of the two reads of a count of pending migrations may wait for its answer. */
const RECORD_READ_LIMIT_MS = 30_000;

/** A query with the time its answer may take: pg reads query_timeout there, its types do not. */
type TimedQuery = QueryConfig & { query_timeout: number };

const WAITING_LINE =
  "waiting for another program to finish bringing the database's tables up to date\n";

/** The moment of each migration in the folder. */
function migrationMomentsIn(migrationsFolder: string): number[] {
  let migrations: MigrationMeta[];
  try {
    migrations = readMigrationFiles({ migrationsFolder });
  } catch (error) {
    const reason = reasonOf(error);
    throw new Error(`could not read the migrations in ${migrationsFolder}: ${reason}`, {
      cause: error,
    });
  }
  return migrations.map((migration) => migration.folderMillis);
}

/** The newest of the moments, or null when there are none. */
function newestOf(moments: readonly number[]): number | null {
  return moments.length === 0 ? null : Math.max(...moments);
}

async function takeLock(client: PoolClient, onLog: LogSink): Promise<void> {
  const tried = await client.query('select pg_try_advisory_lock($1) as held', [
    MIGRATIONS_LOCK_KEY,
  ]);
  const isHeld = tried.rows[0]?.held === true;
  if (isHeld) {
    return;
  }
  onLog(WAITING_LINE);
  await client.query('select pg_advisory_lock($1)', [MIGRATIONS_LOCK_KEY]);
}

async function migrateOn(client: PoolClient, migrationsFolder: string): Promise<void> {
  try {
    await migrate(drizzle({ client }), {
      migrationsFolder,
      migrationsSchema: MIGRATIONS_SCHEMA,
      migrationsTable: MIGRATIONS_TABLE,
    });
  } catch (error) {
    if (error instanceof DrizzleQueryError) {
      // The database's reason, and the statement that names the failed step; the values drizzle
      // gave to it stay in the cause.
      throw new Error(
        `could not bring the database's tables up to date: ${reasonOf(error)}; the statement: ${error.query}`,
        { cause: error },
      );
    }
    // Another error may hold more of its reason in its cause.
    const cause = error instanceof Error && error.cause !== undefined ? error.cause : null;
    const reason = cause === null ? '' : `: ${reasonOf(cause)}`;
    throw new Error(
      `could not bring the database's tables up to date: ${reasonOf(error)}${reason}`,
      {
        cause: error,
      },
    );
  }
}

function momentText(moment: number | null): string {
  return moment === null ? 'none' : new Date(moment).toISOString();
}

/** The moment the answer to NEWEST_APPLIED holds, or null when no migration was applied. */
function newestAppliedIn(result: QueryResult): number | null {
  const newest: unknown = result.rows[0]?.newest ?? null;
  return newest === null ? null : Number(newest);
}

// drizzle applies only migrations newer than the newest one the database has, and says nothing
// when there are none: a database changed by a newer program would be used as it is.
function refuseNewerDatabase(newestApplied: number | null, newestInFolder: number | null): void {
  if (newestApplied === null) {
    return;
  }
  const isNewer = newestInFolder === null || newestApplied > newestInFolder;
  if (isNewer) {
    throw new Error(
      `this database was changed by a newer version of the program: its newest change is ${momentText(newestApplied)}, this program's newest is ${momentText(newestInFolder)}`,
    );
  }
}

/**
 * Brings the database's tables up to date with the migrations of the folder, each applied once,
 * also when several programs open the database at once; refuses a database a newer program changed.
 */
export async function applyMigrations(
  pool: Pool,
  migrationsFolder: string,
  onLog: LogSink,
): Promise<void> {
  const newestInFolder = newestOf(migrationMomentsIn(migrationsFolder));
  const client = await pool.connect();
  try {
    // The lock and the migration share one session; closing it frees the lock.
    await takeLock(client, onLog);
    await migrateOn(client, migrationsFolder);
    refuseNewerDatabase(newestAppliedIn(await client.query(NEWEST_APPLIED)), newestInFolder);
  } finally {
    client.release(true);
  }
}

/** The moment of the newest migration the database has, or null when it has none. Only reads. */
async function readNewestApplied(pool: Pool, limitMs: number): Promise<number | null> {
  const recordQuery: TimedQuery = {
    text: 'select to_regclass($1) as found',
    values: [MIGRATIONS_RECORD],
    query_timeout: limitMs,
  };
  const newestQuery: TimedQuery = { text: NEWEST_APPLIED, query_timeout: limitMs };
  try {
    const record = await pool.query(recordQuery);
    // A program killed between making the cluster and its first tables leaves no record.
    if (record.rows[0]?.found === null) {
      return null;
    }
    return newestAppliedIn(await pool.query(newestQuery));
  } catch (error) {
    throw new Error(`could not read which migrations the database has: ${reasonOf(error)}`, {
      cause: error,
    });
  }
}

/**
 * How many of the folder's migrations applyMigrations would apply: those newer than the newest
 * one the database has, drizzle's own rule. It changes nothing in the database, and refuses one a
 * newer program changed.
 */
export async function pendingMigrations(
  pool: Pool,
  migrationsFolder: string,
  limitMs = RECORD_READ_LIMIT_MS,
): Promise<number> {
  const moments = migrationMomentsIn(migrationsFolder);
  const newestApplied = await readNewestApplied(pool, limitMs);
  refuseNewerDatabase(newestApplied, newestOf(moments));
  if (newestApplied === null) {
    return moments.length;
  }
  return moments.filter((moment) => moment > newestApplied).length;
}
