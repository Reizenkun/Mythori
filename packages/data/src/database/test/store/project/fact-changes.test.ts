import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import { factChangeLines, factChanges } from '../../../store/schema/project/fact-changes.ts';
import { facts } from '../../../store/schema/project/facts.ts';
import { projectLanguages, projects } from '../../../store/schema/project/projects.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';
import { filledProject, LANGUAGE, newFact } from './filled-project.ts';

type ChangeValues = Partial<typeof factChanges.$inferInsert>;
type ChangeLineValues = Partial<typeof factChangeLines.$inferInsert>;

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
const NOT_AN_OBJECT = ['name'] as never;
// No row has it.
const MISSING_UUID = randomUUIDv7();
// A language of one project alone.
const OTHER_LANGUAGE = 'fr';

/** A project with a line, a fact and a change of the fact, of version 1, that touches the line. */
interface ChangedProject {
  projectId: string;
  lineId: string;
  factId: string;
  changeId: string;
}

let testDatabase: TestDatabase;
let db: Database;
let userId: string;
// Two projects no test changes, for the rows that are refused.
let own: ChangedProject;
let other: ChangedProject;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  ({ db, userId } = testDatabase);
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newChanged();
  other = await newChanged();
  await addOtherLanguage(other.projectId);
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function newChanged(): Promise<ChangedProject> {
  const { projectId, lineId } = await filledProject(db, testDatabase);
  const factId = await newFact(db, projectId, 'character');
  const changeId = randomUUIDv7();
  const project = { projectId, lineId, factId, changeId };
  await insertChange(project, { id: changeId, version: 1 });
  await insertChangeLine(project);
  return project;
}

async function addOtherLanguage(projectId: string): Promise<void> {
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: userId });
}

// Each insert below gives only the fields its table requires, and takes others to change. The
// version is the one after that of the change a project has from the start.
function insertChange({ projectId, factId }: ChangedProject, values: ChangeValues = {}) {
  const required = { id: randomUUIDv7(), version: 2, after: {}, reason: 'reason' };
  const model = { changedBy: 'model' } as const;
  return db.insert(factChanges).values({ projectId, factId, ...required, ...model, ...values });
}

function insertChangeLine(
  { projectId, changeId, lineId }: ChangedProject,
  values: ChangeLineValues = {},
) {
  const required = { changeId, lineId, language: LANGUAGE };
  return db.insert(factChangeLines).values({ projectId, ...required, ...values });
}

/** How many rows each table of this file holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  return {
    facts: await db.$count(facts, eq(facts.projectId, projectId)),
    changes: await db.$count(factChanges, eq(factChanges.projectId, projectId)),
    lines: await db.$count(factChangeLines, eq(factChangeLines.projectId, projectId)),
  };
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  test("fact_changes, of what the original says and of a language's", async () => {
    const project = await newChanged();
    const row = {
      id: expect.any(String),
      projectId: project.projectId,
      version: 2,
      factId: project.factId,
      language: null,
      before: null,
      after: {},
      reason: 'reason',
      changedBy: 'model',
      authorId: null,
      createdAt: expect.any(Date),
    };
    expect(await insertChange(project).returning()).toEqual([row]);
    const ofLanguage = await insertChange(project, { language: LANGUAGE }).returning();
    expect(ofLanguage).toEqual([{ ...row, language: LANGUAGE }]);
  });

  test('fact_change_lines', async () => {
    const project = await newChanged();
    const { projectId, lineId } = project;
    const changeId = randomUUIDv7();
    await insertChange(project, { id: changeId });
    const [row] = await insertChangeLine(project, { changeId }).returning();
    expect(row).toEqual({ projectId, changeId, lineId, language: LANGUAGE });
  });
});

describe('a change', () => {
  test('of a version below 1 is refused', async () => {
    expect(await sqlState(insertChange(own, { version: 0 }))).toBe(CHECK_VIOLATION);
  });

  test('tells the fields before and after it by their names, and no other way', async () => {
    const refused = [{ before: NOT_AN_OBJECT }, { after: NOT_AN_OBJECT }];
    for (const values of refused) {
      expect(await sqlState(insertChange(own, values))).toBe(CHECK_VIOLATION);
    }
    const fields = { before: { gender: null }, after: { gender: 'female' } };
    const [row] = await insertChange(await newChanged(), fields).returning();
    expect(row).toMatchObject(fields);
  });

  test('by a word outside the list is refused', async () => {
    // With an author, as every word but the model's has: only the list can refuse it.
    const change = insertChange(own, { changedBy: NOT_A_WORD, authorId: userId });
    expect(await sqlState(change)).toBe(CHECK_VIOLATION);
  });

  test("by a model has no author, and one by a human or on a human's word has one", async () => {
    const authorId = userId;
    const refused: ChangeValues[] = [
      { changedBy: 'model', authorId },
      { changedBy: 'human' },
      { changedBy: 'on_human_word' },
    ];
    for (const values of refused) {
      expect(await sqlState(insertChange(own, values))).toBe(CHECK_VIOLATION);
    }
    const project = await newChanged();
    const taken: ChangeValues[] = [
      { changedBy: 'model' },
      { changedBy: 'human', authorId },
      { changedBy: 'on_human_word', authorId },
    ];
    for (const [n, values] of taken.entries()) {
      expect(await sqlState(insertChange(project, { version: 2 + n, ...values }))).toBe('ok');
    }
  });

  test('has one row for what the original says of a fact, and one for each language', async () => {
    const project = await newChanged();
    await addOtherLanguage(project.projectId);
    const stateOf = (values: ChangeValues) => sqlState(insertChange(project, values));
    // The original's row of version 1 is there from the start.
    expect(await stateOf({ version: 1 })).toBe(UNIQUE_VIOLATION);
    for (const language of [LANGUAGE, OTHER_LANGUAGE]) {
      expect(await stateOf({ version: 1, language })).toBe('ok');
      expect(await stateOf({ version: 1, language })).toBe(UNIQUE_VIOLATION);
    }
    // Another fact of the same change, and the same fact in the next one.
    const factId = await newFact(db, project.projectId, 'term');
    for (const values of [{ version: 1, factId }, { version: 2 }]) {
      expect(await stateOf(values)).toBe('ok');
      expect(await stateOf({ ...values, language: LANGUAGE })).toBe('ok');
    }
  });
});

test('a change touches a line once in each language', async () => {
  const project = await newChanged();
  await addOtherLanguage(project.projectId);
  expect(await sqlState(insertChangeLine(project))).toBe(UNIQUE_VIOLATION);
  const inOther = insertChangeLine(project, { language: OTHER_LANGUAGE });
  expect(await sqlState(inOther)).toBe('ok');
});

describe('a row that names a row it may not is refused', () => {
  test.each<[string, () => PromiseLike<unknown>]>([
    ["fact_changes.fact_id: another project's", () => insertChange(own, { factId: other.factId })],
    [
      "fact_changes.language: another project's",
      () => insertChange(own, { language: OTHER_LANGUAGE }),
    ],
    [
      'fact_changes.author_id: no such user',
      () => insertChange(own, { changedBy: 'human', authorId: MISSING_UUID }),
    ],
    [
      "fact_change_lines.change_id: another project's",
      () => insertChangeLine(own, { changeId: other.changeId }),
    ],
    [
      "fact_change_lines.line_id: another project's",
      () => insertChangeLine(own, { lineId: other.lineId }),
    ],
    [
      "fact_change_lines.language: another project's",
      () => insertChangeLine(own, { language: OTHER_LANGUAGE }),
    ],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('deletes', () => {
  test('a change takes its lines with it, and leaves those of another change', async () => {
    const project = await newChanged();
    const { projectId, changeId } = project;
    const keptId = randomUUIDv7();
    await insertChange(project, { id: keptId });
    await insertChangeLine(project, { changeId: keptId });
    expect(await rowCounts(projectId)).toEqual({ facts: 1, changes: 2, lines: 2 });
    const deletion = db.delete(factChanges).where(eq(factChanges.id, changeId));
    expect(await sqlState(deletion)).toBe('ok');
    const left = db
      .select({ changeId: factChangeLines.changeId })
      .from(factChangeLines)
      .where(eq(factChangeLines.projectId, projectId));
    expect(await left).toEqual([{ changeId: keptId }]);
  });

  test('a fact that has a change is not deleted', async () => {
    const project = await newChanged();
    const deletion = db.delete(facts).where(eq(facts.id, project.factId));
    expect(await sqlState(deletion)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await rowCounts(project.projectId)).toEqual({ facts: 1, changes: 1, lines: 1 });
  });

  test('a project takes its facts and their changes with it, and leaves those of another', async () => {
    const deleted = await newChanged();
    const kept = await newChanged();
    const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
    expect(await sqlState(deletion)).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual({ facts: 0, changes: 0, lines: 0 });
    expect(await rowCounts(kept.projectId)).toEqual({ facts: 1, changes: 1, lines: 1 });
  });
});
