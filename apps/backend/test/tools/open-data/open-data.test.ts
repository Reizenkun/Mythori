import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { EventHub } from '@mythori/data/events/index.ts';
import { expect, test, vi } from 'vitest';
import { dataOpener } from '../../../src/tools/open-data/open-data.ts';

const SETUP = { dataFolder: 'data', onLog: () => undefined };

function fakeDatabase() {
  return {
    db: {} as LocalDatabase['db'],
    account: { userId: 'user', workspaceId: 'workspace' },
    close: vi.fn<() => Promise<void>>(async () => undefined),
  };
}

test('gives the opened database with a hub of events, and its close closes the database', async () => {
  const database = fakeDatabase();
  const open = vi.fn(async () => database);
  const data = await dataOpener({ open })(SETUP);
  expect(open.mock.calls).toEqual([[SETUP]]);
  expect(data.db).toBe(database.db);
  expect(data.account).toBe(database.account);
  expect(data.hub).toBeInstanceOf(EventHub);
  expect(database.close).not.toHaveBeenCalled();
  await data.close();
  expect(database.close).toHaveBeenCalledTimes(1);
});

test('a database that does not open rejects with its own error', async () => {
  const error = new Error('initdb ended with code 1');
  const open = dataOpener({ open: () => Promise.reject(error) });
  await expect(open(SETUP)).rejects.toBe(error);
});
