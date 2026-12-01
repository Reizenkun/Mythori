import type { PostgresPrograms, RunningServer } from './database.ts';

/** A PostgreSQL server of its own for a test file, in a temporary data folder. */
export interface TestServer {
  programs: PostgresPrograms;
  server: RunningServer;
  password: string;
  /** The connection string of one of the server's databases, the default one when none is named. */
  connectionString(database?: string): string;
  /** Creates a new empty database and returns its connection string. */
  newDatabase(): Promise<string>;
  stop(): Promise<void>;
}
