import type { Database } from '../../database/index.ts';

/** A migrated database of a test file's own, with the one user and workspace of a local database. */
export interface TestDatabase {
  db: Database;
  userId: string;
  workspaceId: string;
  dataFolder: string;
  /** Closes the database and removes the data folder; a close that rejects leaves the folder. */
  close(): Promise<void>;
}
