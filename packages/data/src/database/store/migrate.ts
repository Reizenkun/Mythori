import { fileURLToPath } from 'node:url';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool, PoolClient } from 'pg';
import { reasonOf } from '../../errors/index.ts';
import type { LogSink } from '../types/database.ts';

// Set by the build that puts the backend into one file: the migrations' place, seen from that
// file. From the sources it is not declared.
declare const MYTHORI_MIGRATIONS_PLACE: string | undefined;

/** The program's own migrations, which come with it. */
export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL(
    typeof MYTHORI_MIGRATIONS_PLACE === 'string' ? MYTHORI_MIGRATIONS_PLACE : '../../../migrations',
    import.meta.url,
  ),
);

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

const WAITING_LINE =
  "waiting for another program to finish bringing the database's tables up to date\n";

/** The moment of the newest migration in the folder, or null when it holds none. */
function newestMigrationIn(migrationsFolder: string): number | null {
  let migrations: MigrationMeta[];
  try {
    migrations = readMigrationFiles({ migrationsFolder });
  } catch (error) {
    const reason = reasonOf(error);
    throw new Error(`could not read the migrations in ${migrationsFolder}: ${reason}`, {
      cause: error,
    });
  }
  let newest: number | null = null;
  for (const migration of migrations) {
    if (newest === null || migration.folderMillis > newest) {
      newest = migration.folderMillis;
    }
  }
  return newest;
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

// drizzle applies only migrations newer than the newest one the database has, and says nothing
// when there are none: a database changed by a newer program would be used as it is.
async function refuseNewerDatabase(
  client: PoolClient,
  newestInFolder: number | null,
): Promise<void> {
  const result = await client.query(`select max(created_at) as newest from ${MIGRATIONS_RECORD}`);
  const newestApplied: unknown = result.rows[0]?.newest ?? null;
  if (newestApplied === null) {
    return;
  }
  const applied = Number(newestApplied);
  const isNewer = newestInFolder === null || applied > newestInFolder;
  if (isNewer) {
    throw new Error(
      `this database was changed by a newer version of the program: its newest change is ${momentText(applied)}, this program's newest is ${momentText(newestInFolder)}`,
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
  const newestInFolder = newestMigrationIn(migrationsFolder);
  const client = await pool.connect();
  try {
    // The lock and the migration share one session; closing it frees the lock.
    await takeLock(client, onLog);
    await migrateOn(client, migrationsFolder);
    await refuseNewerDatabase(client, newestInFolder);
  } finally {
    client.release(true);
  }
}
