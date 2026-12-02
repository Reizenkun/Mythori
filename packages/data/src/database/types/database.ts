import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

/** The database as the other parts query it. */
export type Database = NodePgDatabase;

/** What a store function gets inside db.transaction. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface OpenDatabase {
  db: Database;
  /**
   * Ends the connections, waiting for queries in flight; for the local database then stops
   * the server and rejects when it was not stopped in order. A second call returns the first
   * call's promise.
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

/** One process in the system's process table: its id, its parent's id and its creation in Unix milliseconds. */
export interface ProcessRow {
  id: number;
  parent: number;
  createdMs: number;
}

/** The root of a process tree to kill: a process this program spawned. */
export interface TreeRoot {
  processId: number;
  /** Date.now() just before the process was spawned. */
  spawnedAtMs: number;
  /**
   * False once Node has seen the process exit. While it is true Node still holds the process,
   * so its id cannot be another process's.
   */
  isRunning(): boolean;
  /** Date.now() when Node saw the process exit; null while isRunning() is true. */
  exitSeenAtMs(): number | null;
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
