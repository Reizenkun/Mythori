import type { Database } from '../../database/index.ts';

/** The database a test file of the runs works on. */
export interface RunsDatabase {
  db: Database;
  /** The test database's one user. */
  userId: string;
  /** The test database's own workspace. */
  workspaceId: string;
  /** A second workspace, for the runs of another one. */
  otherWorkspaceId: string;
}

/** A row another connection holds locked: release it in a finally. */
export interface HeldRow {
  locked: Promise<void>;
  release: () => void;
  done: Promise<void>;
}
