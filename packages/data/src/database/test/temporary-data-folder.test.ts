import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProcessRow } from '@mythori/system/processes/index.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { databasePlaces } from '../system/data-folder.ts';
import type { PostmasterFile } from '../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  removeTemporaryDataFoldersAfter,
  serverRowIn,
  temporaryDataFolder,
} from './temporary-data-folder.ts';

// Counts the readings of the process table, and lets a test give the table, make its reading
// fail, or act while it is being read. The real table is read otherwise. The removal of the
// folder it names as unremovable fails.
const gate = vi.hoisted(() => ({
  readings: 0,
  table: null as Error | ProcessRow[] | null,
  whileReading: null as (() => Promise<void>) | null,
  unremovable: null as string | null,
}));
const unremovableError = vi.hoisted(() => new Error('the folder of this test cannot be removed'));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    rm: async (...args: Parameters<typeof real.rm>): Promise<void> => {
      if (args[0] === gate.unremovable) {
        throw unremovableError;
      }
      await real.rm(...args);
    },
  };
});

vi.mock('@mythori/system/processes/index.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mythori/system/processes/index.ts')>();
  return {
    ...real,
    readProcessTable: async (timeoutMs: number): Promise<ProcessRow[]> => {
      gate.readings++;
      await gate.whileReading?.();
      if (gate.table instanceof Error) {
        throw gate.table;
      }
      return gate.table ?? (await real.readProcessTable(timeoutMs));
    },
  };
});

const IS_WINDOWS = process.platform === 'win32';
// The start second of a server that ended long before any process now running was made.
const OLD_SECOND = 1_000_000_000;
// Above the largest id Linux gives a process; no process has it on Windows.
const NO_SUCH_ID = 999_999_999;

const lockFiles: string[] = [];
const testRoots: string[] = [];

async function dataFolderOfTest(): Promise<string> {
  const dataFolder = await temporaryDataFolder();
  testRoots.push(dirname(dataFolder));
  return dataFolder;
}

/** A temporary root whose cluster folder holds a lock file as a server writes it. */
async function rootWithLockFile(processId: number, startLine: number | string): Promise<string> {
  const dataFolder = await dataFolderOfTest();
  const { clusterFolder } = databasePlaces(dataFolder);
  await mkdir(clusterFolder, { recursive: true });
  const lines = [processId, clusterFolder, startLine, 54_321, '', '127.0.0.1', '', 'ready'];
  const lockFile = join(clusterFolder, 'postmaster.pid');
  await writeFile(lockFile, `${lines.join('\n')}\n`, 'utf8');
  lockFiles.push(lockFile);
  return dirname(dataFolder);
}

function thisSecond(): number {
  return Math.floor(Date.now() / 1000);
}

function stillRunsIn(root: string): string {
  return `a database server (process ${process.pid}) still runs in ${root}`;
}

async function removalError(removal = removeTemporaryDataFolders()): Promise<Error> {
  const error = await removal.catch((thrown: unknown) => thrown);
  if (!(error instanceof Error)) {
    throw new Error('the removal did not fail');
  }
  return error;
}

afterEach(async () => {
  gate.unremovable = null;
  gate.readings = 0;
  gate.table = null;
  gate.whileReading = null;
  for (const lockFile of lockFiles.splice(0)) {
    await rm(lockFile, { force: true });
  }
  await removeTemporaryDataFolders();
  for (const root of testRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
}, DATABASE_TEST_TIMEOUT_MS);

// The default comes from the package's vitest.config.ts. With it a database test that forgot its
// limit still outlasts a start or a stop of a server, and ends with the server's own reason.
test('a test that names no limit waits as long as a database test that names one', ({ task }) => {
  expect(task.timeout).toBeGreaterThanOrEqual(DATABASE_TEST_TIMEOUT_MS);
});

describe('serverRowIn', () => {
  const ID = 500;
  const S = 1_700_000_000;

  function madeAt(createdMs: number): ProcessRow {
    return { id: ID, parent: 1, createdMs };
  }

  function lockFileFrom(startedAtSeconds: number | null): PostmasterFile {
    return { processId: ID, startedAtSeconds, status: 'ready' };
  }

  test.each([
    { name: 'an empty table', rows: [] },
    {
      name: 'other ids only, one of them a child of the id',
      rows: [
        { id: 400, parent: 1, createdMs: S * 1000 },
        { id: 600, parent: ID, createdMs: S * 1000 },
      ],
    },
    { name: 'the id made 1,200 ms after the start second', rows: [madeAt(S * 1000 + 1_200)] },
    { name: 'the id made three seconds after the start second', rows: [madeAt((S + 3) * 1000)] },
    { name: 'the id made an hour later', rows: [madeAt((S + 3600) * 1000)] },
  ])('finds no server in $name', ({ rows }) => {
    expect(serverRowIn(rows, lockFileFrom(S))).toBeNull();
  });

  test.each([
    { name: 'made before the start second', createdMs: S * 1000 - 400, start: S },
    { name: 'made at the end of the start second', createdMs: S * 1000 + 999, start: S },
    { name: 'made just inside the allowance', createdMs: S * 1000 + 1_199, start: S },
    { name: 'whose creation time is unknown', createdMs: 0, start: S },
    { name: 'when the file has no start second', createdMs: (S + 3600) * 1000, start: null },
  ])('takes for the server the process $name', ({ createdMs, start }) => {
    const row = madeAt(createdMs);
    const other = { id: 600, parent: ID, createdMs: S * 1000 };
    expect(serverRowIn([other, row], lockFileFrom(start))).toBe(row);
  });
});

// No PostgreSQL is started here: the test's own process stands in for a server left running.
describe('removeTemporaryDataFolders', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('removes a root without a lock file', async () => {
    const root = dirname(await dataFolderOfTest());
    await removeTemporaryDataFolders();
    expect(existsSync(root)).toBe(false);
  });

  test('removes a root whose lock file names an id no process has', async () => {
    const root = await rootWithLockFile(NO_SUCH_ID, OLD_SECOND);
    await removeTemporaryDataFolders();
    expect(existsSync(root)).toBe(false);
  });

  test.runIf(IS_WINDOWS)(
    'removes a root whose lock file names an id another process took later',
    async () => {
      const root = await rootWithLockFile(process.pid, OLD_SECOND);
      await removeTemporaryDataFolders();
      expect(existsSync(root)).toBe(false);
    },
  );

  test('keeps the root of a server left running and fails with its evidence', async () => {
    const startSecond = thisSecond();
    const root = await rootWithLockFile(process.pid, startSecond);
    const error = await removalError();
    expect(error.message).toContain(stillRunsIn(root));
    if (IS_WINDOWS) {
      const evidence = `made at Unix ms \\d+, and the lock file names the start second ${startSecond}$`;
      expect(error.message).toMatch(new RegExp(evidence));
    }
    expect(existsSync(root)).toBe(true);
  });

  test.runIf(IS_WINDOWS)(
    'keeps the root and fails with the reason when the process table cannot be read',
    async () => {
      const tableError = new Error('the table of this test cannot be read');
      gate.table = tableError;
      const root = await rootWithLockFile(process.pid, thisSecond());
      const error = await removalError();
      expect(error.message).toContain('could not be told');
      expect(error.message).toContain(root);
      expect(error.message).toContain(tableError.message);
      expect(error.cause).toBe(tableError);
      expect(existsSync(root)).toBe(true);
    },
  );

  test.runIf(IS_WINDOWS)('says so when neither time is known', async () => {
    gate.table = [{ id: process.pid, parent: 1, createdMs: 0 }];
    const root = await rootWithLockFile(process.pid, 'no second');
    const error = await removalError();
    expect(error.message).toContain(stillRunsIn(root));
    expect(error.message).toMatch(
      /made at an unknown time, and the lock file names no start second$/,
    );
  });

  test('keeps only the root of the server left running, and the next call forgets it', async () => {
    const staleRoot = await rootWithLockFile(NO_SUCH_ID, OLD_SECOND);
    const serverRoot = await rootWithLockFile(process.pid, thisSecond());
    const error = await removalError();
    expect(error.message).toContain(stillRunsIn(serverRoot));
    expect(error.message).not.toContain(staleRoot);
    expect(existsSync(staleRoot)).toBe(false);
    expect(existsSync(serverRoot)).toBe(true);
    await expect(removeTemporaryDataFolders()).resolves.toBeUndefined();
  });

  test.runIf(IS_WINDOWS)('judges every root by one reading of the process table', async () => {
    const staleRoot = await rootWithLockFile(process.pid, OLD_SECOND);
    const serverRoot = await rootWithLockFile(process.pid, thisSecond());
    const error = await removalError();
    expect(error.message).toContain(stillRunsIn(serverRoot));
    expect(error.message).not.toContain(staleRoot);
    expect(existsSync(staleRoot)).toBe(false);
    expect(existsSync(serverRoot)).toBe(true);
    expect(gate.readings).toBe(1);
  });

  test.runIf(IS_WINDOWS)(
    'leaves a folder made while the process table is read to the next call',
    async () => {
      let laterRoot = '';
      gate.table = [];
      gate.whileReading = async () => {
        laterRoot = dirname(await dataFolderOfTest());
      };
      await rootWithLockFile(process.pid, OLD_SECOND);
      await removeTemporaryDataFolders();
      expect(existsSync(laterRoot)).toBe(true);
      await removeTemporaryDataFolders();
      expect(existsSync(laterRoot)).toBe(false);
    },
  );

  test('tells of a server left running and of a root that cannot be removed', async () => {
    const lockedRoot = dirname(await dataFolderOfTest());
    gate.unremovable = lockedRoot;
    const serverRoot = await rootWithLockFile(process.pid, thisSecond());
    const error = await removalError();
    if (!(error instanceof AggregateError)) {
      throw new Error('one failure was not told', { cause: error });
    }
    expect(error.errors).toHaveLength(2);
    expect(error.errors).toContain(unremovableError);
    expect(error.errors).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining(stillRunsIn(serverRoot)) }),
    );
    expect(error.message).toContain(stillRunsIn(serverRoot));
    expect(error.message).toContain(unremovableError.message);
    expect(existsSync(lockedRoot)).toBe(true);
    expect(existsSync(serverRoot)).toBe(true);
  });

  test('removes the other roots when one cannot be removed', async () => {
    gate.unremovable = dirname(await dataFolderOfTest());
    const otherRoot = dirname(await dataFolderOfTest());
    expect(await removalError()).toBe(unremovableError);
    expect(existsSync(otherRoot)).toBe(false);
  });

  test('keeps a root whose lock file cannot be read, and removes the others', async () => {
    const dataFolder = await dataFolderOfTest();
    const root = dirname(dataFolder);
    // A folder in the file's place: it is there, and no read of it succeeds.
    await mkdir(join(databasePlaces(dataFolder).clusterFolder, 'postmaster.pid'), {
      recursive: true,
    });
    const otherRoot = dirname(await dataFolderOfTest());
    const error = await removalError();
    expect(error.message).toContain(`the lock file in ${root} could not be read`);
    expect(error.cause).toMatchObject({ code: 'EISDIR' });
    expect(existsSync(otherRoot)).toBe(false);
    expect(existsSync(root)).toBe(true);
    await expect(removeTemporaryDataFolders()).resolves.toBeUndefined();
  });
});

describe('removeTemporaryDataFoldersAfter', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const stopError = new Error('the stop of this test failed');
  const failingStop = (): Promise<void> => Promise.reject(stopError);

  test('removes the roots after stops that resolve, and one with nothing to stop', async () => {
    const root = dirname(await dataFolderOfTest());
    await removeTemporaryDataFoldersAfter(
      () => Promise.resolve(),
      () => undefined,
    );
    expect(existsSync(root)).toBe(false);
  });

  test('removes the roots after a stop that fails, and fails with its error', async () => {
    const root = dirname(await dataFolderOfTest());
    expect(await removalError(removeTemporaryDataFoldersAfter(failingStop))).toBe(stopError);
    expect(existsSync(root)).toBe(false);
  });

  test('runs the second stop after a first that fails', async () => {
    const secondStop = vi.fn(() => Promise.resolve());
    const removal = removeTemporaryDataFoldersAfter(failingStop, secondStop);
    expect(await removalError(removal)).toBe(stopError);
    expect(secondStop).toHaveBeenCalledTimes(1);
  });

  test('tells of a stop that fails and of a server left running', async () => {
    const root = await rootWithLockFile(process.pid, thisSecond());
    const error = await removalError(removeTemporaryDataFoldersAfter(failingStop));
    expect(error).toBeInstanceOf(AggregateError);
    expect(error).toMatchObject({
      errors: [stopError, { message: expect.stringContaining(stillRunsIn(root)) }],
    });
  });
});
