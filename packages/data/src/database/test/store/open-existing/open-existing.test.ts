import { mkdir, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { applyMigrations, MIGRATIONS_RECORD } from '../../../store/migrate.ts';
import { openExistingLocalDatabase, openLocalDatabase } from '../../../store/open.ts';
import { ownConnection } from '../../../store/own-connection.ts';
import { createCluster } from '../../../system/cluster.ts';
import { databasePlaces } from '../../../system/data-folder.ts';
import { readPostmasterFile } from '../../../system/server.ts';
import { postgresPrograms } from '../../../tools/postgres-programs.ts';
import type { ExistingOpen, LocalDatabase } from '../../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../../temporary-data-folder.ts';
import {
  allMigrationsButTheNewest,
  endLeftServer,
  onItsServer,
  programMigrations,
  traceOf,
} from './folder-states.ts';

/** A creation of a cluster held at its last step. */
interface HeldCreation {
  /** Resolves when all of the cluster is written, and only its rename to `pg` is left. */
  reached: PromiseWithResolvers<void>;
  released: PromiseWithResolvers<void>;
}

const creation = vi.hoisted(() => ({ holdNext: null as HeldCreation | null }));
/** What another program does right after the next look at a path. */
const look = vi.hoisted(() => ({ afterNext: null as (() => Promise<void>) | null }));
/** The failure of the next stop of a server, told after the server has stopped. */
const stop = vi.hoisted(() => ({ failNext: null as Error | null }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const looked = async (looking: Promise<unknown>): Promise<unknown> => {
    const { afterNext } = look;
    look.afterNext = null;
    try {
      return await looking;
    } finally {
      await afterNext?.();
    }
  };
  return {
    ...actual,
    stat: (...args: Parameters<typeof actual.stat>) => looked(actual.stat(...args)),
    lstat: (...args: Parameters<typeof actual.lstat>) => looked(actual.lstat(...args)),
  };
});

vi.mock('../../../system/server.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../system/server.ts')>();
  return {
    ...actual,
    stopServer: async (...args: Parameters<typeof actual.stopServer>): Promise<void> => {
      const failure = stop.failNext;
      stop.failNext = null;
      await actual.stopServer(...args);
      if (failure !== null) {
        throw failure;
      }
    },
  };
});

vi.mock('../../../system/data-folder.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../system/data-folder.ts')>();
  return {
    ...actual,
    renameWhenFree: async (from: string, to: string): Promise<void> => {
      const held = creation.holdNext;
      if (held !== null) {
        creation.holdNext = null;
        held.reached.resolve();
        await held.released.promise;
      }
      await actual.renameWhenFree(from, to);
    },
  };
});

const FOREIGN_TEXT = 'what another program left here';
const RECOVERY_LINE = 'automatic recovery in progress';
const NEWER_THAN_ANY = Date.UTC(2100, 0, 1);

const databases: LocalDatabase[] = [];
const dataFolders: string[] = [];

async function newDataFolder(): Promise<string> {
  const dataFolder = await temporaryDataFolder();
  dataFolders.push(dataFolder);
  return dataFolder;
}

/** Opens the folder as the running program does. */
async function openAsProgram(dataFolder: string): Promise<LocalDatabase> {
  const database = await openLocalDatabase({ dataFolder, onLog: () => {} });
  databases.push(database);
  return database;
}

/** Opens the folder's existing database, and leaves one that lacks migrations as it is. */
async function openExisting(dataFolder: string, logs: string[] = []): Promise<ExistingOpen> {
  const onLog = (text: string): void => {
    logs.push(text);
  };
  const open = await openExistingLocalDatabase({ dataFolder, onLog, bringForward: false });
  if (open.kind === 'opened') {
    databases.push(open.database);
  }
  return open;
}

function openedOf(open: ExistingOpen): LocalDatabase {
  if (open.kind !== 'opened') {
    throw new Error(`the database was not opened: ${JSON.stringify(open)}`);
  }
  return open.database;
}

async function isServerOn(dataFolder: string): Promise<boolean> {
  const file = await readPostmasterFile(databasePlaces(dataFolder).clusterFolder);
  return file !== null;
}

/** What a start of a server on the folder writes, and the password a creation writes. */
async function startTraces(dataFolder: string): Promise<string[]> {
  const { clusterFolder, passwordFile } = databasePlaces(dataFolder);
  const paths = [
    join(clusterFolder, 'postmaster.pid'),
    join(clusterFolder, 'postmaster.opts'),
    passwordFile,
  ];
  return Promise.all(paths.map((path) => readFile(path, 'utf8')));
}

async function leaveForeignCreation(dataFolder: string): Promise<string> {
  const { unfinishedClusterFolder } = databasePlaces(dataFolder);
  const foreignFile = join(unfinishedClusterFolder, 'PG_VERSION');
  await mkdir(unfinishedClusterFolder);
  await writeFile(foreignFile, FOREIGN_TEXT);
  return foreignFile;
}

async function keptIds(database: LocalDatabase): Promise<number[]> {
  const result = await database.db.execute(sql`select id from kept order by id`);
  return result.rows.map((row) => Number(row.id));
}

afterAll(async () => {
  await Promise.allSettled(databases.map((database) => database.close()));
  const stops = dataFolders.map((dataFolder) => () => endLeftServer(dataFolder));
  await removeTemporaryDataFoldersAfter(...stops);
}, DATABASE_TEST_TIMEOUT_MS);

describe('a folder with no finished database', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('an empty folder stays empty', async () => {
    const dataFolder = await newDataFolder();
    expect(await openExisting(dataFolder)).toEqual({ kind: 'no_database' });
    expect(await readdir(dataFolder)).toEqual([]);
  });

  test('a folder that is not there is not made', async () => {
    const parent = await newDataFolder();
    expect(await openExisting(join(parent, 'missing'))).toEqual({ kind: 'no_database' });
    expect(await readdir(parent)).toEqual([]);
  });

  test('a foreign unfinished creation keeps its file, and no password appears', async () => {
    const dataFolder = await newDataFolder();
    const foreignFile = await leaveForeignCreation(dataFolder);
    const before = await traceOf(dataFolder);
    expect(await openExisting(dataFolder)).toEqual({ kind: 'no_database' });
    expect(await traceOf(dataFolder)).toEqual(before);
    expect(await readFile(foreignFile, 'utf8')).toBe(FOREIGN_TEXT);
  });

  test('a creation that ends between the looks at the folder is no damaged database', async () => {
    const dataFolder = await newDataFolder();
    await leaveForeignCreation(dataFolder);
    const { clusterFolder, unfinishedClusterFolder } = databasePlaces(dataFolder);
    look.afterNext = () => rename(unfinishedClusterFolder, clusterFolder);
    expect(await openExisting(dataFolder)).toEqual({ kind: 'no_database' });
    expect(await readdir(dataFolder)).toEqual(['pg']);
  });
});

describe('a folder whose database cannot be told', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('a database without its version file is refused by name, and stays as it is', async () => {
    const dataFolder = await newDataFolder();
    const { clusterFolder, passwordFile } = databasePlaces(dataFolder);
    await mkdir(join(clusterFolder, 'base'), { recursive: true });
    await writeFile(join(clusterFolder, 'base', '1259'), FOREIGN_TEXT);
    await writeFile(passwordFile, FOREIGN_TEXT);
    const before = await traceOf(dataFolder);
    await expect(openExisting(dataFolder)).rejects.toThrow(
      `the database in ${clusterFolder} is not whole: its file PG_VERSION is missing`,
    );
    expect(await traceOf(dataFolder)).toEqual(before);
  });

  test('a database behind a link whose disk is away is refused, and the link stays', async () => {
    const dataFolder = await newDataFolder();
    const { clusterFolder } = databasePlaces(dataFolder);
    await symlink(join(dataFolder, 'away'), clusterFolder, 'junction');
    await expect(openExisting(dataFolder)).rejects.toThrow(`the database in ${clusterFolder}`);
    expect(await readdir(dataFolder)).toEqual(['pg']);
  });

  test('a file in the place of the data folder is refused with its cause', async () => {
    const file = join(await newDataFolder(), 'a file');
    await writeFile(file, FOREIGN_TEXT);
    const opening = openExisting(file);
    await expect(opening).rejects.toThrow(`could not read the data folder ${file}: ENOTDIR`);
    await expect(opening).rejects.toHaveProperty('cause.code', 'ENOTDIR');
    expect(await readFile(file, 'utf8')).toBe(FOREIGN_TEXT);
  });
});

describe('beside the program, as one story in one data folder', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, () => {
  let dataFolder: string;
  let program: LocalDatabase;
  let tool: LocalDatabase;

  beforeAll(async () => {
    dataFolder = await newDataFolder();
  });

  test('a creation in progress is not touched, and goes on to its end', async () => {
    const held: HeldCreation = {
      reached: Promise.withResolvers<void>(),
      released: Promise.withResolvers<void>(),
    };
    creation.holdNext = held;
    const creating = openAsProgram(dataFolder);
    try {
      // A creation that fails before its last step ends the wait with its own reason.
      await Promise.race([held.reached.promise, creating]);
      const before = await traceOf(dataFolder);
      expect(Object.keys(before)).toContain(join('pg-new', 'PG_VERSION'));
      expect(Object.keys(before)).toContain('pg-password');
      expect(await openExisting(dataFolder)).toEqual({ kind: 'no_database' });
      expect(await traceOf(dataFolder)).toEqual(before);
    } finally {
      held.released.resolve();
      await Promise.allSettled([creating]);
    }
    program = await creating;
    await program.db.execute(sql`create table kept (id integer primary key)`);
    await program.db.execute(sql`insert into kept values (1)`);
  });

  test('a folder the program runs on is refused, and the program goes on', async () => {
    const before = await startTraces(dataFolder);
    await expect(openExisting(dataFolder)).rejects.toThrow('postmaster.pid');
    expect(await startTraces(dataFolder)).toEqual(before);
    expect(await keptIds(program)).toEqual([1]);
    await program.close();
  });

  test('a database with every migration is opened, beside a foreign unfinished creation', async () => {
    const foreignFile = await leaveForeignCreation(dataFolder);
    tool = openedOf(await openExisting(dataFolder));
    expect(tool.account).toEqual(program.account);
    expect(await keptIds(tool)).toEqual([1]);
    expect(await readFile(foreignFile, 'utf8')).toBe(FOREIGN_TEXT);
  });

  test('the program started meanwhile is refused, and the open database goes on', async () => {
    const before = await startTraces(dataFolder);
    await expect(openAsProgram(dataFolder)).rejects.toThrow('postmaster.pid');
    expect(await startTraces(dataFolder)).toEqual(before);
    expect(await keptIds(tool)).toEqual([1]);
  });

  test('a close in the middle of a transaction rolls it back and stops the server in order', async () => {
    const connection = await ownConnection(tool.db);
    try {
      await connection.query('begin');
      await connection.query('insert into kept values (2)');
      await expect(tool.close()).rejects.toThrow('1 still taken');
      expect(await isServerOn(dataFolder)).toBe(false);
    } finally {
      connection.release(true);
    }
    const logs: string[] = [];
    const again = openedOf(await openExisting(dataFolder, logs));
    expect(logs.join('')).not.toContain(RECOVERY_LINE);
    expect(await keptIds(again)).toEqual([1]);
    await again.close();
  });

  // The last of the story: the program of this version opens the folder no more.
  test('a database a newer program changed is refused, and no server is left', async () => {
    await onItsServer(dataFolder, (pool) =>
      pool.query(`insert into ${MIGRATIONS_RECORD} (hash, created_at) values ('newer', $1)`, [
        NEWER_THAN_ANY,
      ]),
    );
    await expect(openExisting(dataFolder)).rejects.toThrow('newer version of the program');
    expect(await isServerOn(dataFolder)).toBe(false);
    const bringingForward = openExistingLocalDatabase({
      dataFolder,
      onLog: () => {},
      bringForward: true,
    });
    await expect(bringingForward).rejects.toThrow('newer version of the program');
    expect(await isServerOn(dataFolder)).toBe(false);
  });
});

describe('a database that lacks migrations, as one story in one data folder', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, () => {
  let dataFolder: string;

  async function appliedMigrations(): Promise<number> {
    return onItsServer(dataFolder, async (pool) => {
      const result = await pool.query(`select count(*)::int as applied from ${MIGRATIONS_RECORD}`);
      return result.rows[0].applied;
    });
  }

  beforeAll(async () => {
    dataFolder = await newDataFolder();
    await createCluster(await postgresPrograms(), databasePlaces(dataFolder));
  }, DATABASE_TEST_TIMEOUT_MS);

  test('a cluster whose tables were never made lacks them all, and gets none', async () => {
    const pending = await programMigrations();
    expect(await openExisting(dataFolder)).toEqual({ kind: 'behind', pending });
    expect(await isServerOn(dataFolder)).toBe(false);
    expect(await openExisting(dataFolder)).toEqual({ kind: 'behind', pending });
  });

  test('a database one migration behind is told, its server stopped in order before the answer', async () => {
    const older = await allMigrationsButTheNewest();
    await onItsServer(dataFolder, (pool) => applyMigrations(pool, older, () => {}));
    expect(await openExisting(dataFolder)).toEqual({ kind: 'behind', pending: 1 });
    expect(await isServerOn(dataFolder)).toBe(false);
    expect(await appliedMigrations()).toBe((await programMigrations()) - 1);
  });

  test('a stop that fails after the count tells the count too', async () => {
    const failure = new Error('a stop failed on purpose');
    stop.failNext = failure;
    const opening = openExisting(dataFolder);
    await expect(opening).rejects.toThrow(
      "the database lacks 1 of the program's migrations; and a stop failed on purpose",
    );
    await expect(opening).rejects.toHaveProperty('cause', failure);
  });

  test('a caller that changes its setup while the open waits changes nothing', async () => {
    const setup = { dataFolder, onLog: () => {}, bringForward: false };
    const opening = openExistingLocalDatabase(setup);
    setup.bringForward = true;
    setup.dataFolder = join(dataFolder, 'missing');
    expect(await opening).toEqual({ kind: 'behind', pending: 1 });
  });

  test('brought forward on request, it is opened with every migration', async () => {
    const open = await openExistingLocalDatabase({
      dataFolder,
      onLog: () => {},
      bringForward: true,
    });
    const database = openedOf(open);
    databases.push(database);
    expect(database.account.userId).not.toBe('');
    await database.close();
    expect(await appliedMigrations()).toBe(await programMigrations());
    const again = openedOf(await openExisting(dataFolder));
    expect(again.account).toEqual(database.account);
    await again.close();
  });
});
