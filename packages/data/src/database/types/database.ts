import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { QueryConfig } from 'pg';

/** The database as the other parts query it. */
export type Database = NodePgDatabase;

/** What a store function gets inside db.transaction. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** A query with the time its answer may take: pg reads query_timeout there, its types do not. */
export type TimedQuery = QueryConfig & { query_timeout: number };

export interface OpenDatabase {
  db: Database;
  /**
   * Ends the connections, waiting up to its limit for those still taken (a query in flight
   * among them), being opened or being closed; past the limit it rejects with how many are still
   * taken and being opened. For the local database it then stops the server in either case,
   * which ends the connections still taken under their holders, and rejects when the server was
   * not stopped in order. A server database's connections still taken stay with their holders
   * and are closed when given back. A second call returns the first call's promise.
   */
  close(): Promise<void>;
}

/** The one user and the one workspace of a local database. */
export interface FirstAccount {
  userId: string;
  workspaceId: string;
}

export interface LocalDatabase extends OpenDatabase {
  account: FirstAccount;
}

export interface LocalDatabaseSetup {
  dataFolder: string;
  onLog: LogSink;
}

export interface ExistingDatabaseSetup extends LocalDatabaseSetup {
  /** Whether a database that lacks migrations is brought forward, or left as it is. */
  bringForward: boolean;
}

/**
 * How the open of a local database that is never made ended. `no_database`: the folder has none, or
 * one is still being made there, and nothing in it was touched; a damaged one is an error instead.
 * `behind`: the database lacks this many migrations and still does; its server is stopped again.
 */
export type ExistingOpen =
  | { kind: 'opened'; database: LocalDatabase }
  | { kind: 'no_database' }
  | { kind: 'behind'; pending: number };

/** The three PostgreSQL programs the part runs: full paths on Windows, names found through PATH elsewhere. */
export interface PostgresPrograms {
  initdb: string;
  postgres: string;
  pgCtl: string;
}

/** Where the database keeps its things inside the data folder. */
export interface DatabasePlaces {
  clusterFolder: string;
  unfinishedClusterFolder: string;
  passwordFile: string;
}

/** Receives what PostgreSQL prints, in pieces as they arrive: a piece may hold several lines or part of one. */
export type LogSink = (text: string) => void;

/** What the server's own postmaster.pid says: its process id, its start and its status. */
export interface PostmasterFile {
  processId: number;
  /** The second the server started, by the system's clock; null when that line is not one. */
  startedAtSeconds: number | null;
  status: string;
}

/** What a start needs besides its port. */
export interface ServerSetup {
  programs: PostgresPrograms;
  clusterFolder: string;
  onLog: LogSink;
  /** How long a server that is not ready may print nothing before the start gives up on it. */
  startSilenceMs?: number;
}

export interface ServerStart extends ServerSetup {
  port: number;
}

export interface RunningServer {
  processId: number;
  port: number;
  clusterFolder: string;
  /** Date.now() just before the server's process was spawned. */
  spawnedAtMs: number;
  /** Resolves when the server's process has ended, however it ended. */
  exited: Promise<void>;
  isRunning(): boolean;
  /** Date.now() when Node saw the process exit; null while isRunning() is true. */
  exitSeenAtMs(): number | null;
}
