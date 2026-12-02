import { randomUUIDv7 } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Database, FirstAccount, Transaction } from '../types/database.ts';
import { users, workspaces } from './schema/accounts.ts';

// The interface shows its own words for an empty name, so the database holds no language and no
// personal data.
const NO_NAME = '';

async function oldestUser(transaction: Transaction): Promise<string> {
  const [oldest] = await transaction
    .select({ id: users.id })
    .from(users)
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);
  if (oldest !== undefined) {
    return oldest.id;
  }
  const id = randomUUIDv7();
  await transaction.insert(users).values({ id, name: NO_NAME });
  return id;
}

async function oldestWorkspaceOf(transaction: Transaction, ownerId: string): Promise<string> {
  const [oldest] = await transaction
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, ownerId))
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
    .limit(1);
  if (oldest !== undefined) {
    return oldest.id;
  }
  const id = randomUUIDv7();
  await transaction.insert(workspaces).values({ id, name: NO_NAME, ownerId });
  return id;
}

/**
 * The one user and the one workspace of a local database: the oldest ones, made the first time.
 * A row that is there is never changed.
 */
export function ensureFirstAccount(db: Database): Promise<FirstAccount> {
  return db.transaction(async (transaction) => {
    // Two calls at once would each find no user and make one. The lock conflicts with itself, so
    // the second waits, and its next statement sees what the first committed.
    await transaction.execute(sql`lock table ${users}, ${workspaces} in share row exclusive mode`);
    const userId = await oldestUser(transaction);
    const workspaceId = await oldestWorkspaceOf(transaction, userId);
    return { userId, workspaceId };
  });
}
