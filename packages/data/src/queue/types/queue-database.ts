import type { Database } from '../../database/index.ts';
import type { NewJob } from './queue.ts';

/** The database a test file of the queue works on. */
export interface QueueDatabase {
  db: Database;
  /** The test database's one user, the owner of both workspaces. */
  userId: string;
  /** The test database's own workspace. */
  workspaceId: string;
  /** A second workspace, for the jobs of another one. */
  otherWorkspaceId: string;
  /** A job of workspaceId. */
  job(kind: string, scope: string, more?: Partial<NewJob>): NewJob;
}
