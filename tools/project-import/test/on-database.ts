import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { openExistingLocalDatabase } from '@mythori/data/database/index.ts';

type OpenDatabase = Pick<LocalDatabase, 'db'> & LocalDatabase['account'];

/** Opens the folder as Mythori has it, for the work, and closes it. */
export async function onDatabase<T>(
  dataFolder: string,
  work: (database: OpenDatabase) => Promise<T>,
): Promise<T> {
  const open = await openExistingLocalDatabase({
    dataFolder,
    onLog: () => {},
    bringForward: false,
  });
  if (open.kind !== 'opened') {
    throw new Error(`the data folder was not opened: ${open.kind}`);
  }
  const { db, account, close } = open.database;
  try {
    return await work({ db, ...account });
  } finally {
    await close();
  }
}
