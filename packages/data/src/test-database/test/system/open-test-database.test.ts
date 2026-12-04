import { existsSync } from 'node:fs';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, test, vi } from 'vitest';
import type { LocalDatabase, LocalDatabaseSetup } from '../../../database/index.ts';
import { users, workspaces } from '../../../database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../system/open-test-database.ts';
import type { TestDatabase } from '../../types/test-database.ts';

const opening = vi.hoisted(() => ({
  failNext: null as Error | null,
  failedFolder: '',
  hasFolderAtFailure: false,
}));

vi.mock('../../../database/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../database/index.ts')>();
  return {
    ...actual,
    openLocalDatabase: async (setup: LocalDatabaseSetup): Promise<LocalDatabase> => {
      const failure = opening.failNext;
      if (failure !== null) {
        opening.failNext = null;
        opening.failedFolder = setup.dataFolder;
        opening.hasFolderAtFailure = existsSync(setup.dataFolder);
        throw failure;
      }
      return actual.openLocalDatabase(setup);
    },
  };
});

let database: TestDatabase | undefined;

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

describe('openTestDatabase', { timeout: TEST_DATABASE_TIMEOUT_MS }, () => {
  test('gives a database with one user, who owns the workspace it names', async () => {
    database = await openTestDatabase();
    const { db, userId, workspaceId } = database;
    expect(await db.$count(users)).toBe(1);
    const owned = and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId));
    expect(await db.$count(workspaces, owned)).toBe(1);
  });

  test('a close removes the data folder, and the database answers no more', async () => {
    if (database === undefined) {
      throw new Error('the test before opened no database');
    }
    await database.close();
    expect(existsSync(database.dataFolder)).toBe(false);
    await expect(database.db.execute(sql`select 1`)).rejects.toThrow();
  });

  test('an open that fails removes the folder it made, and is the error', async () => {
    const failure = new Error('the open failed on purpose');
    opening.failNext = failure;
    await expect(openTestDatabase()).rejects.toBe(failure);
    expect(opening.hasFolderAtFailure).toBe(true);
    expect(existsSync(opening.failedFolder)).toBe(false);
  });
});
