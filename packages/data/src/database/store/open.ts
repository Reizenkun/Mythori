import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { reasonOf } from '../../errors/index.ts';
import { createCluster, hasCluster, hasWholeCluster } from '../system/cluster.ts';
import { databasePlaces, readPassword } from '../system/data-folder.ts';
import { startServerOnFreePort, stopServer } from '../system/server.ts';
import { postgresPrograms } from '../tools/postgres-programs.ts';
import type {
  Database,
  DatabasePlaces,
  ExistingDatabaseSetup,
  ExistingOpen,
  FirstAccount,
  LocalDatabase,
  LocalDatabaseSetup,
  LogSink,
  OpenDatabase,
  PostgresPrograms,
  RunningServer,
} from '../types/database.ts';
import { connect, endPool, localPoolConfig } from './connect.ts';
import { ensureFirstAccount } from './first-account.ts';
import { applyMigrations, MIGRATIONS_FOLDER, pendingMigrations } from './migrate.ts';

/** The encoding a database must keep its text in, as PostgreSQL names it. */
const TEXT_ENCODING = 'UTF8';

/**
 * How long a close of the database waits for the connections still taken, being opened or being
 * closed.
 */
export const CLOSE_WAIT_MS = 2_000;

/** A close that runs once: every later call returns the first call's promise. */
function closeOnce(close: () => Promise<void>): () => Promise<void> {
  let closing: Promise<void> | null = null;
  return () => {
    closing ??= close();
    return closing;
  };
}

/** What a start of the local database's server needs. */
interface LocalStart {
  programs: PostgresPrograms;
  places: DatabasePlaces;
  onLog: LogSink;
  /** Whether the migrations the database lacks are applied, or only counted. */
  bringForward: boolean;
}

/** The local database with its server running. */
interface StartedDatabase extends OpenDatabase {
  /** How many of the program's migrations the database lacks. */
  pending: number;
}

/** Applies the migrations the database lacks, when the start asks for it; how many it lacks then. */
async function pendingAfter(start: LocalStart, pool: Pool): Promise<number> {
  if (!start.bringForward) {
    return pendingMigrations(pool, MIGRATIONS_FOLDER);
  }
  await applyMigrations(pool, MIGRATIONS_FOLDER, start.onLog);
  return 0;
}

/**
 * Takes down what a failed open had made, each step by its own limit and whatever the step before
 * it gave: the pool, then the server if it still runs. Returns the reasons of the steps that failed.
 */
async function takeDown(
  programs: PostgresPrograms,
  server: RunningServer,
  pool: Pool | undefined,
): Promise<string[]> {
  const reasons: string[] = [];
  if (pool !== undefined) {
    try {
      await endPool(pool, CLOSE_WAIT_MS);
    } catch (endError) {
      reasons.push(reasonOf(endError));
    }
  }
  if (server.isRunning()) {
    try {
      await stopServer(programs, server);
    } catch (stopError) {
      reasons.push(reasonOf(stopError));
    }
  }
  return reasons;
}

/** A pool to the started local server, and what its database lacks; on failure no server is left. */
async function connectToLocalServer(
  start: LocalStart,
  server: RunningServer,
  password: string,
): Promise<{ pool: Pool; pending: number }> {
  let pool: Pool | undefined;
  try {
    pool = await connect(localPoolConfig(server.port, password), start.onLog);
    const pending = await pendingAfter(start, pool);
    if (!server.isRunning()) {
      throw new Error('the database server ended while the database was being opened');
    }
    return { pool, pending };
  } catch (error) {
    const reasons = await takeDown(start.programs, server, pool);
    if (reasons.length === 0) {
      throw error;
    }
    throw new Error([reasonOf(error), ...reasons].join('; and '), { cause: error });
  }
}

/**
 * Ends the pool by the close's limit, then stops the local server whatever the end's outcome: a
 * connection still taken does not keep the server running. When both fail, both reasons are said.
 */
async function closeLocal(
  programs: PostgresPrograms,
  server: RunningServer,
  pool: Pool,
): Promise<void> {
  try {
    await endPool(pool, CLOSE_WAIT_MS);
  } catch (endError) {
    try {
      await stopServer(programs, server);
    } catch (stopError) {
      throw new Error(`${reasonOf(endError)}; and ${reasonOf(stopError)}`, { cause: endError });
    }
    throw endError;
  }
  await stopServer(programs, server);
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
      throw new Error(`${reasonOf(error)}; and ${reasonOf(closeError)}`, { cause: error });
    }
    throw error;
  }
}

/** Starts the server of a finished cluster and connects to it; on failure no server is left. */
async function startLocalDatabase(start: LocalStart): Promise<StartedDatabase> {
  const { programs, places, onLog } = start;
  // Before any process: a password that cannot be read leaves no server to stop.
  const password = await readPassword(places);
  const server = await startServerOnFreePort({
    programs,
    clusterFolder: places.clusterFolder,
    onLog,
  });
  const { pool, pending } = await connectToLocalServer(start, server, password);
  const close = closeOnce(() => closeLocal(programs, server, pool));
  return { db: drizzle({ client: pool }), close, pending };
}

/**
 * Opens the local database in the data folder: creates its cluster the first time, starts its
 * server, brings its tables up to date and makes its one user and workspace the first time.
 */
export async function openLocalDatabase(setup: LocalDatabaseSetup): Promise<LocalDatabase> {
  const { dataFolder, onLog } = setup;
  const places = databasePlaces(dataFolder);
  const programs = await postgresPrograms();
  if (!(await hasCluster(places))) {
    await createCluster(programs, places);
  }
  const start = { programs, places, onLog, bringForward: true };
  const { db, close } = await startLocalDatabase(start);
  const account = await firstAccountOrClose(db, close);
  return { db, close, account };
}

/** Closes a database that lacks migrations; a close that fails says that it lacks them too. */
async function closeBehind(close: () => Promise<void>, pending: number): Promise<void> {
  try {
    await close();
  } catch (error) {
    throw new Error(
      `the database lacks ${pending} of the program's migrations; and ${reasonOf(error)}`,
      { cause: error },
    );
  }
}

/**
 * Opens the local database the data folder already has, and never makes one: another program may
 * be running on the folder, or making its database there, at this moment. Before the server's
 * start takes PostgreSQL's own lock the folder is only read, so a server that already runs on it
 * makes the open fail and nothing more. A database that lacks migrations is changed only when
 * bringForward says so: a program older than this one refuses it afterwards.
 */
export async function openExistingLocalDatabase(
  setup: ExistingDatabaseSetup,
): Promise<ExistingOpen> {
  // Copied at the call: a caller that changes its object while the open waits does not change it.
  const { dataFolder, onLog, bringForward } = setup;
  const places = databasePlaces(dataFolder);
  if (!(await hasWholeCluster(places))) {
    return { kind: 'no_database' };
  }
  const programs = await postgresPrograms();
  const started = await startLocalDatabase({ programs, places, onLog, bringForward });
  const { db, close, pending } = started;
  if (pending > 0) {
    await closeBehind(close, pending);
    return { kind: 'behind', pending };
  }
  const account = await firstAccountOrClose(db, close);
  return { kind: 'opened', database: { db, close, account } };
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
  const close = closeOnce(() => endPool(pool, CLOSE_WAIT_MS));
  return { db: drizzle({ client: pool }), close };
}
