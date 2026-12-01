import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createCluster, hasCluster } from '../tools/cluster.ts';
import { databasePlaces, readPassword } from '../tools/data-folder.ts';
import { postgresPrograms } from '../tools/postgres-programs.ts';
import { startServerOnFreePort, stopServer } from '../tools/server.ts';
import type {
  Database,
  FirstAccount,
  LocalDatabase,
  LocalDatabaseSetup,
  LogSink,
  OpenDatabase,
  PostgresPrograms,
  RunningServer,
} from '../types/database.ts';
import { connect, localPoolConfig } from './connect.ts';
import { ensureFirstAccount } from './first-account.ts';
import { applyMigrations, MIGRATIONS_FOLDER } from './migrate.ts';

/** The encoding a database must keep its text in, as PostgreSQL names it. */
const TEXT_ENCODING = 'UTF8';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A close that runs once: every later call returns the first call's promise. */
function closeOnce(close: () => Promise<void>): () => Promise<void> {
  let closing: Promise<void> | null = null;
  return () => {
    closing ??= close();
    return closing;
  };
}

/** A pool to the started local server with the tables up to date; on failure no server is left. */
async function connectToLocalServer(
  programs: PostgresPrograms,
  server: RunningServer,
  password: string,
  onLog: LogSink,
): Promise<Pool> {
  let pool: Pool | undefined;
  try {
    pool = await connect(localPoolConfig(server.port, password), onLog);
    await applyMigrations(pool, MIGRATIONS_FOLDER, onLog);
    if (!server.isRunning()) {
      throw new Error('the database server ended while the database was being opened');
    }
    return pool;
  } catch (error) {
    await pool?.end();
    if (server.isRunning()) {
      try {
        await stopServer(programs, server);
      } catch (stopError) {
        throw new Error(`${messageOf(error)}; and ${messageOf(stopError)}`, { cause: error });
      }
    }
    throw error;
  }
}

/** The local database's one user and workspace; when they cannot be made, the database is closed. */
async function firstAccountOrClose(
  db: Database,
  close: () => Promise<void>,
): Promise<FirstAccount> {
  try {
    return await ensureFirstAccount(db);
  } catch (error) {
    try {
      await close();
    } catch (closeError) {
      throw new Error(`${messageOf(error)}; and ${messageOf(closeError)}`, { cause: error });
    }
    throw error;
  }
}

/**
 * Opens the local database in the data folder: creates its cluster the first time, starts its
 * server, brings its tables up to date and makes its one user and workspace the first time.
 */
export async function openLocalDatabase(setup: LocalDatabaseSetup): Promise<LocalDatabase> {
  const places = databasePlaces(setup.dataFolder);
  const programs = await postgresPrograms();
  if (!(await hasCluster(places))) {
    await createCluster(programs, places);
  }
  // Before any process: a password that cannot be read leaves no server to stop.
  const password = await readPassword(places);
  const server = await startServerOnFreePort({
    programs,
    clusterFolder: places.clusterFolder,
    onLog: setup.onLog,
  });
  const pool = await connectToLocalServer(programs, server, password, setup.onLog);
  const close = closeOnce(async () => {
    try {
      await pool.end();
    } finally {
      await stopServer(programs, server);
    }
  });
  const db = drizzle({ client: pool });
  const account = await firstAccountOrClose(db, close);
  return { db, close, account };
}

// The program keeps text of any language. A database in another encoding refuses the letters it
// cannot hold, or, as SQL_ASCII, keeps bytes it never checks.
async function refuseOtherEncoding(pool: Pool): Promise<void> {
  const result = await pool.query('show server_encoding');
  const encoding: unknown = result.rows[0]?.server_encoding;
  if (encoding !== TEXT_ENCODING) {
    throw new Error(
      `the database's encoding is ${String(encoding)}, and the program needs ${TEXT_ENCODING}`,
    );
  }
}

/** Opens a server's database by its connection string and brings its tables up to date. */
export async function openServerDatabase(
  connectionString: string,
  onLog: LogSink,
): Promise<OpenDatabase> {
  // An empty string would silently try localhost:5432 (measured).
  if (connectionString.trim() === '') {
    throw new Error("the database's connection string is empty");
  }
  const pool = await connect({ connectionString }, onLog);
  try {
    await refuseOtherEncoding(pool);
    await applyMigrations(pool, MIGRATIONS_FOLDER, onLog);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const close = closeOnce(() => pool.end());
  return { db: drizzle({ client: pool }), close };
}
