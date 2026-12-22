import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { ensureFirstAccount } from '../../store/first-account.ts';
import { openLocalDatabase, openServerDatabase } from '../../store/open.ts';
import { users, workspaces } from '../../store/schema/accounts.ts';
import { databasePlaces } from '../../system/data-folder.ts';
import { readPostmasterFile } from '../../system/server.ts';
import type { Database, FirstAccount, LocalDatabase, OpenDatabase } from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

const making = vi.hoisted(() => ({ failNext: null as Error | null }));

vi.mock('../../store/first-account.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/first-account.ts')>();
  return {
    ...actual,
    ensureFirstAccount: async (
      ...args: Parameters<typeof actual.ensureFirstAccount>
    ): Promise<FirstAccount> => {
      const failure = making.failNext;
      if (failure !== null) {
        making.failNext = null;
        throw failure;
      }
      return actual.ensureFirstAccount(...args);
    },
  };
});

// The character of a UUID's text that names its version.
const UUID_VERSION_INDEX = 14;
const CALLS_AT_ONCE = 8;

let testServer: TestServer;
const opened: OpenDatabase[] = [];

async function freshDatabase(): Promise<Database> {
  const database = await openServerDatabase(await testServer.newDatabase(), () => {});
  opened.push(database);
  return database.db;
}

async function accountRows(db: Database) {
  return {
    users: await db.select().from(users).orderBy(asc(users.id)),
    workspaces: await db.select().from(workspaces).orderBy(asc(workspaces.id)),
  };
}

async function insertTheirUser(db: Database): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(users).values({ id, name: 'theirs' });
  return id;
}

beforeAll(async () => {
  testServer = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  await Promise.allSettled(opened.map((database) => database.close()));
  await removeTemporaryDataFoldersAfter(() => testServer?.stop());
}, DATABASE_TEST_TIMEOUT_MS);

describe('ensureFirstAccount', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('makes one user and one workspace it owns in an empty database', async () => {
    const db = await freshDatabase();
    const account = await ensureFirstAccount(db);
    expect(account.userId.charAt(UUID_VERSION_INDEX)).toBe('7');
    expect(account.workspaceId.charAt(UUID_VERSION_INDEX)).toBe('7');
    expect(await accountRows(db)).toEqual({
      users: [
        {
          id: account.userId,
          name: '',
          email: null,
          emailVerified: false,
          image: null,
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
      ],
      workspaces: [
        { id: account.workspaceId, name: '', ownerId: account.userId, createdAt: expect.any(Date) },
      ],
    });
  });

  test('a second call gives the same ids and changes no column', async () => {
    const db = await freshDatabase();
    const account = await ensureFirstAccount(db);
    const rowsBefore = await accountRows(db);
    expect(await ensureFirstAccount(db)).toEqual(account);
    expect(await accountRows(db)).toEqual(rowsBefore);
  });

  test('eight calls at once make one user and one workspace', async () => {
    const db = await freshDatabase();
    const calls = Array.from({ length: CALLS_AT_ONCE }, () => ensureFirstAccount(db));
    const accounts = await Promise.all(calls);
    expect(accounts).toEqual(Array(CALLS_AT_ONCE).fill(accounts[0]));
    const rows = await accountRows(db);
    expect(rows.users).toHaveLength(1);
    expect(rows.workspaces).toHaveLength(1);
  });

  test('a user with no workspace gets one, and no second user appears', async () => {
    const db = await freshDatabase();
    const userId = await insertTheirUser(db);
    const account = await ensureFirstAccount(db);
    expect(account.userId).toBe(userId);
    const rows = await accountRows(db);
    expect(rows.users.map((user) => user.id)).toEqual([userId]);
    expect(rows.workspaces).toEqual([
      { id: account.workspaceId, name: '', ownerId: userId, createdAt: expect.any(Date) },
    ]);
  });

  test('with a user and a workspace there, nothing is written', async () => {
    const db = await freshDatabase();
    const userId = await insertTheirUser(db);
    const workspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: workspaceId, name: 'theirs', ownerId: userId });
    const rowsBefore = await accountRows(db);
    expect(await ensureFirstAccount(db)).toEqual({ userId, workspaceId });
    expect(await accountRows(db)).toEqual(rowsBefore);
  });
});

describe('openLocalDatabase and its account, as one story in one data folder', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, () => {
  let dataFolder: string;
  let first: FirstAccount;

  async function open(): Promise<LocalDatabase> {
    const database = await openLocalDatabase({ dataFolder, onLog: () => {} });
    opened.push(database);
    return database;
  }

  beforeAll(async () => {
    dataFolder = await temporaryDataFolder();
  });

  test('a new data folder gets an account whose rows are there', async () => {
    const database = await open();
    first = database.account;
    const owned = and(eq(workspaces.id, first.workspaceId), eq(workspaces.ownerId, first.userId));
    expect(await database.db.$count(workspaces, owned)).toBe(1);
    expect(await database.db.$count(users, eq(users.id, first.userId))).toBe(1);
    await database.close();
  });

  test('the folder opened again gives the same account', async () => {
    const database = await open();
    expect(database.account).toEqual(first);
    await database.close();
  });

  test('an account that cannot be made fails the open and leaves no server, and the next open succeeds', async () => {
    const failure = new Error('making the account failed on purpose');
    making.failNext = failure;
    await expect(open()).rejects.toBe(failure);
    expect(await readPostmasterFile(databasePlaces(dataFolder).clusterFolder)).toBeNull();
    const database = await open();
    expect(database.account).toEqual(first);
    await database.close();
  });
});
