import { type SQL, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ensureFirstAccount } from '../../store/first-account.ts';
import { MIGRATIONS_FOLDER, MIGRATIONS_RECORD } from '../../store/migrate.ts';
import { openLocalDatabase, openServerDatabase } from '../../store/open.ts';
import { roleHolds } from '../../store/schema/model-services.ts';
import type { Database, OpenDatabase } from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

const TABLES = [
  'address_translations',
  'addresses',
  'character_translations',
  'characters',
  'decision_lines',
  'decisions',
  'events',
  'fact_change_lines',
  'fact_changes',
  'facts',
  'job_attempts',
  'jobs',
  'line_source_history',
  'line_translation_versions',
  'line_translations',
  'lines',
  'model_calls',
  'model_choices',
  'model_service_models',
  'model_services',
  'output_places',
  'project_import_parts',
  'project_languages',
  'project_members',
  'projects',
  'prompt_names',
  'role_holds',
  'runs',
  'scene_edges',
  'scene_narrators',
  'scenes',
  'settings',
  'source_version_files',
  'source_versions',
  'speakers',
  'term_bearers',
  'term_translations',
  'terms',
  'users',
  'workspaces',
];

/** The program's tables as PostgreSQL holds them. */
interface Catalog {
  columns: Record<string, unknown>[];
  indexes: Record<string, unknown>[];
  constraints: Record<string, unknown>[];
}

/** One applied migration: the hash of its SQL and its moment in the journal. */
interface MigrationEntry {
  hash: string;
  createdAt: number;
}

const COLUMNS = sql`
  select table_name, column_name, data_type, is_nullable, column_default, is_identity,
    identity_generation
  from information_schema.columns
  where table_schema = 'public'
  order by table_name, ordinal_position`;

const INDEXES = sql`
  select tablename, indexname, indexdef
  from pg_indexes
  where schemaname = 'public'
  order by tablename, indexname`;

const CONSTRAINTS = sql`
  select pg_class.relname as table_name, pg_constraint.conname as name,
    pg_get_constraintdef(pg_constraint.oid) as definition
  from pg_constraint
  join pg_class on pg_class.oid = pg_constraint.conrelid
  join pg_namespace on pg_namespace.oid = pg_class.relnamespace
  where pg_namespace.nspname = 'public'
  order by table_name, name`;

let testServer: TestServer;
const opened: OpenDatabase[] = [];

async function openLocal(dataFolder: string): Promise<OpenDatabase> {
  const database = await openLocalDatabase({ dataFolder, onLog: () => {} });
  opened.push(database);
  return database;
}

async function openByString(connectionString: string): Promise<OpenDatabase> {
  const database = await openServerDatabase(connectionString, () => {});
  opened.push(database);
  return database;
}

/** Rows of a catalog query; none at all means the catalog could not be read. */
async function catalogRows(
  db: Database,
  what: string,
  query: SQL,
): Promise<Record<string, unknown>[]> {
  const result = await db.execute(query);
  if (result.rows.length === 0) {
    throw new Error(`the catalog gave no ${what} of the program's tables`);
  }
  return result.rows;
}

async function catalogOf(db: Database): Promise<Catalog> {
  return {
    columns: await catalogRows(db, 'columns', COLUMNS),
    indexes: await catalogRows(db, 'indexes', INDEXES),
    constraints: await catalogRows(db, 'constraints', CONSTRAINTS),
  };
}

async function tablesOf(db: Database): Promise<string[]> {
  const result = await db.execute(
    sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
  );
  return result.rows.map((row) => String(row.table_name));
}

async function recordOf(db: Database): Promise<Record<string, unknown>[]> {
  const result = await db.execute(
    sql`select id, hash, created_at from ${sql.raw(MIGRATIONS_RECORD)} order by id`,
  );
  return result.rows;
}

/** Each migration of the program as its record row names it. */
function journalEntries(): MigrationEntry[] {
  const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
  return migrations.map((migration) => ({
    hash: migration.hash,
    createdAt: migration.folderMillis,
  }));
}

function entriesOf(record: Record<string, unknown>[]): MigrationEntry[] {
  return record.map((row) => ({ hash: String(row.hash), createdAt: Number(row.created_at) }));
}

function indexDefinition(catalog: Catalog, name: string): unknown {
  return catalog.indexes.find((row) => row.indexname === name)?.indexdef;
}

beforeAll(async () => {
  testServer = await startTestServer();
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(...opened.map((database) => () => database.close()), () =>
    testServer?.stop(),
  );
}, DATABASE_TEST_TIMEOUT_MS);

describe("the program's migrations", { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let dataFolder: string;
  let connectionString: string;
  let localCatalog: Catalog;
  let localRecord: Record<string, unknown>[];
  let serverCatalog: Catalog;
  let serverRecord: Record<string, unknown>[];

  test('a new local data folder gets the forty tables, and a record row for each migration', async () => {
    dataFolder = await temporaryDataFolder();
    const database = await openLocal(dataFolder);
    expect(await tablesOf(database.db)).toEqual(TABLES);
    localRecord = await recordOf(database.db);
    expect(entriesOf(localRecord)).toEqual(journalEntries());
    localCatalog = await catalogOf(database.db);
    await database.close();
  });

  test('a local data folder opened again keeps its tables and its record as they were', async () => {
    const again = await openLocal(dataFolder);
    expect(await catalogOf(again.db)).toEqual(localCatalog);
    expect(await recordOf(again.db)).toEqual(localRecord);
    await again.close();
  });

  test('an empty database opened by its string gets the forty tables', async () => {
    connectionString = await testServer.newDatabase();
    const database = await openByString(connectionString);
    expect(await tablesOf(database.db)).toEqual(TABLES);
    serverRecord = await recordOf(database.db);
    expect(entriesOf(serverRecord)).toEqual(journalEntries());
    serverCatalog = await catalogOf(database.db);
    await database.close();
  });

  test('a database opened by its string again keeps its tables and its record as they were', async () => {
    const again = await openByString(connectionString);
    expect(await catalogOf(again.db)).toEqual(serverCatalog);
    expect(await recordOf(again.db)).toEqual(serverRecord);
    await again.close();
  });

  test('the local database and the one opened by its string have the same tables', () => {
    expect(localCatalog).toEqual(serverCatalog);
  });

  test('the indexes hold what drizzle cannot say and what the queue, the events and a split job are read by', () => {
    expect(indexDefinition(serverCatalog, 'jobs_standing_scope')).toBe(
      "CREATE UNIQUE INDEX jobs_standing_scope ON public.jobs USING btree (workspace_id, project_id, kind, scope) NULLS NOT DISTINCT WHERE (status <> 'superseded'::text)",
    );
    expect(indexDefinition(serverCatalog, 'jobs_claim')).toBe(
      "CREATE INDEX jobs_claim ON public.jobs USING btree (priority, id) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]))",
    );
    expect(indexDefinition(serverCatalog, 'jobs_worker_deaths')).toBe(
      "CREATE INDEX jobs_worker_deaths ON public.jobs USING btree (workspace_id, id) WHERE ((worker_deaths > 0) AND (status = ANY (ARRAY['queued'::text, 'running'::text])))",
    );
    expect(indexDefinition(serverCatalog, 'events_workspace_channel_id')).toBe(
      'CREATE INDEX events_workspace_channel_id ON public.events USING btree (workspace_id, channel, id)',
    );
    expect(indexDefinition(serverCatalog, 'jobs_parent')).toBe(
      'CREATE INDEX jobs_parent ON public.jobs USING btree (parent_id) WHERE (parent_id IS NOT NULL)',
    );
  });

  // The rows of the other tables are in schema.test.ts, those of a project in project/.
  test('the smallest row of role_holds gives back its defaults, that of a column added later too', async () => {
    const { db } = await openByString(await testServer.newDatabase());
    const { workspaceId } = await ensureFirstAccount(db);
    const given = { workspaceId, field: 'strong', reason: 'reason' } as const;
    const [row] = await db.insert(roleHolds).values(given).returning();
    const unset = { detail: null, retryAt: null, failedJobIds: [] };
    expect(row).toEqual({ ...given, ...unset, since: expect.any(Date) });
  });
});
