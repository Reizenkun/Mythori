import { randomUUIDv7 } from 'node:crypto';
import { roleHolds, workspaces } from '@mythori/data/database/index.ts';
import type { LoopSetup } from '@mythori/data/queue/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { dataOpener } from '../../../src/tools/open-data/open-data.ts';
import type { OpenData } from '../../../src/types/open-data.ts';

const SECOND_MS = 1_000;
const HOUR_MS = 3_600_000;
/** What the clock shows at the first reading. */
const T = Date.UTC(2026, 11, 22, 10, 0, 0);
// A few short queries, on a machine that may be loaded.
const READING_TEST_TIMEOUT_MS = 60_000;

let database: TestDatabase;
let otherWorkspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  const { db, userId } = database;
  otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

afterEach(() => {
  vi.useRealTimers();
});

/** The open data over the test database, and the setup its loop, a stand-in, was started with. */
async function openedData(): Promise<{ data: OpenData; setup: LoopSetup }> {
  const { db, userId, workspaceId, dataFolder } = database;
  const setups: LoopSetup[] = [];
  const open = dataOpener({
    // Its close leaves the test database open: the file closes it.
    open: async () => ({ db, account: { userId, workspaceId }, close: async () => undefined }),
    removeOldEvents: async () => undefined,
    startLoop: (setup) => {
      setups.push(setup);
      return {
        isLeading: () => true,
        nudge: () => undefined,
        stop: async () => undefined,
        inHand: () => [],
      };
    },
    kinds: () => [],
    limits: async () => ({}),
    journal: () => undefined,
  });
  const data = await open({ dataFolder, onLog: () => undefined });
  const [setup] = setups;
  if (setup === undefined) {
    throw new Error('no loop was started');
  }
  return { data, setup };
}

describe('the holds the loop is given', { timeout: READING_TEST_TIMEOUT_MS }, () => {
  test('are those of the opened database and of the workspace asked for, at the time of each call', async () => {
    const { db, workspaceId } = database;
    const reason = 'transient';
    const ahead = new Date(T + HOUR_MS);
    const past = new Date(T - SECOND_MS);
    await db.insert(roleHolds).values([
      { workspaceId, field: 'junior', reason, retryAt: ahead, failedJobIds: [7, 8] },
      { workspaceId, field: 'middle', reason, retryAt: past, failedJobIds: [9] },
      { workspaceId, field: 'strong', reason, retryAt: null },
      { workspaceId: otherWorkspaceId, field: 'uncensored', reason, retryAt: ahead },
    ]);
    const others = [
      { field: 'middle', isWaiting: false, failedJobIds: [9] },
      { field: 'strong', isWaiting: false, failedJobIds: [] },
    ];
    // Date alone: the database's connection keeps its real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T);
    const { data, setup } = await openedData();
    try {
      expect(await setup.waiting(workspaceId)).toEqual([
        { field: 'junior', isWaiting: true, failedJobIds: [7, 8] },
        ...others,
      ]);
      expect(await setup.waiting(otherWorkspaceId)).toEqual([
        { field: 'uncensored', isWaiting: true, failedJobIds: [] },
      ]);
      vi.setSystemTime(T + 2 * HOUR_MS);
      expect(await setup.waiting(workspaceId)).toEqual([
        { field: 'junior', isWaiting: false, failedJobIds: [7, 8] },
        ...others,
      ]);
    } finally {
      await data.close();
    }
  });
});
