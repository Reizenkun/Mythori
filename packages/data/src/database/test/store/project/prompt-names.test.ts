import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  insertTestProject,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { projectLanguages, projects } from '../../../store/schema/project/projects.ts';
import { promptNames } from '../../../store/schema/project/prompt-names.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
const LANGUAGE = 'ko';

let testDatabase: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;
let projectId: string;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  ({ db, userId, workspaceId } = testDatabase);
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  projectId = await newProject();
});

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function newProject(): Promise<string> {
  const id = await insertTestProject(db, { workspaceId, userId });
  await db.insert(projectLanguages).values({ projectId: id, language: LANGUAGE, addedBy: userId });
  return id;
}

/** Inserts the fields the table requires, and takes others to change. */
function insertName(values: Partial<typeof promptNames.$inferInsert> = {}) {
  const required = { language: LANGUAGE, position: 0, kind: 'term', source: 'source' } as const;
  return db.insert(promptNames).values({ projectId, ...required, ...values });
}

test('the smallest row gives back its defaults', async () => {
  const [row] = await insertName().returning();
  expect(row).toEqual({
    projectId,
    language: LANGUAGE,
    position: 0,
    kind: 'term',
    source: 'source',
    aliases: [],
    target: null,
    note: null,
    mentionNote: null,
  });
});

test('a word outside the list and a position below 0 are refused', async () => {
  expect(await sqlState(insertName({ kind: NOT_A_WORD }))).toBe(CHECK_VIOLATION);
  expect(await sqlState(insertName({ position: -1 }))).toBe(CHECK_VIOLATION);
});

test('a position is held by one name of the language', async () => {
  expect(await sqlState(insertName())).toBe('ok');
  expect(await sqlState(insertName())).toBe(UNIQUE_VIOLATION);
  expect(await sqlState(insertName({ position: 1 }))).toBe('ok');
});

test('a language the project does not have is refused', async () => {
  expect(await sqlState(insertName({ language: 'fr' }))).toBe(FOREIGN_KEY_VIOLATION);
});

test('a deleted project takes its names with it, and leaves those of another', async () => {
  const kept = await newProject();
  await insertName();
  await insertName({ projectId: kept });
  expect(await sqlState(db.delete(projects).where(eq(projects.id, projectId)))).toBe('ok');
  expect(await db.$count(promptNames, eq(promptNames.projectId, projectId))).toBe(0);
  expect(await db.$count(promptNames, eq(promptNames.projectId, kept))).toBe(1);
});
