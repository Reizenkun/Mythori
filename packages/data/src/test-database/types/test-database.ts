import type { Database } from '../../database/index.ts';

/** A migrated database of a test file's own, with the one user and workspace of a local database. */
export interface TestDatabase {
  db: Database;
  userId: string;
  workspaceId: string;
  dataFolder: string;
  /** Stops the server and removes the data folder. */
  close(): Promise<void>;
}
