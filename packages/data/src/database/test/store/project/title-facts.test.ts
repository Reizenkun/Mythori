import { randomUUIDv7 } from 'node:crypto';
import { gender, narratorPerson } from '@mythori/shared/schemas/project/facts.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import {
  characters,
  facts,
  sceneNarrators,
  termBearers,
  terms,
  termTranslations,
} from '../../../store/schema/project/facts.ts';
import { scenes } from '../../../store/schema/project/lines.ts';
import { projects } from '../../../store/schema/project/projects.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';
import { filledProject, LANGUAGE, newFact } from './filled-project.ts';

type BearerValues = Partial<typeof termBearers.$inferInsert>;
type NarratorValues = Partial<typeof sceneNarrators.$inferInsert>;

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
const NOT_A_LIST = { person: 'first' } as never;
const NOT_AN_OBJECT = ['lady'] as never;

/** A project with a title, the character it is said of, and two scenes nobody narrates yet. */
interface TitledProject {
  projectId: string;
  termId: string;
  characterId: string;
  sceneId: string;
  laterSceneId: string;
}

let testDatabase: TestDatabase;
let db: Database;
// Two projects no test adds a bearer or a narrator to, for the rows that are refused.
let own: TitledProject;
let other: TitledProject;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  db = testDatabase.db;
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newTitled();
  other = await newTitled();
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function newTitled(): Promise<TitledProject> {
  const { projectId, sceneId } = await filledProject(db, testDatabase);
  const termId = await newTitle(projectId);
  const characterId = await newCard(projectId);
  const laterSceneId = await newScene(projectId);
  return { projectId, termId, characterId, sceneId, laterSceneId };
}

async function newTitle(projectId: string): Promise<string> {
  const id = await newFact(db, projectId, 'term');
  await db.insert(terms).values({ id, projectId, source: 'title', termKind: 'person' });
  return id;
}

async function newCard(projectId: string): Promise<string> {
  const id = await newFact(db, projectId, 'character');
  await db.insert(characters).values({ id, projectId, sourceName: `name ${id}` });
  return id;
}

async function newScene(projectId: string): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(scenes).values({ id, projectId, key: `scene ${id}`, position: 1 });
  return id;
}

// Each insert below gives only the fields its table requires, and takes others to change.
function insertBearer(
  { projectId, termId, characterId }: TitledProject,
  values: BearerValues = {},
) {
  const required = { id: randomUUIDv7(), termId, characterId };
  return db.insert(termBearers).values({ projectId, ...required, ...values });
}

function insertNarrator(
  { projectId, sceneId }: TitledProject,
  id: string,
  values: NarratorValues = {},
) {
  return db.insert(sceneNarrators).values({ id, projectId, sceneId, ...values });
}

/** Tries the narrator with a new head row of his: what the database says of him. */
async function narratorState(project: TitledProject, values: NarratorValues = {}): Promise<string> {
  const id = await newFact(db, project.projectId, 'narrator');
  return await sqlState(insertNarrator(project, id, values));
}

function deleteFact(id: string) {
  return db.delete(facts).where(eq(facts.id, id));
}

/** How many rows of the project the two tables hold, and its head rows of every kind. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  return {
    heads: await db.$count(facts, eq(facts.projectId, projectId)),
    bearers: await db.$count(termBearers, eq(termBearers.projectId, projectId)),
    narrators: await db.$count(sceneNarrators, eq(sceneNarrators.projectId, projectId)),
  };
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  test('term_bearers, of a character in the whole game', async () => {
    const project = await newTitled();
    const { projectId, termId, characterId } = project;
    const id = randomUUIDv7();
    const [row] = await insertBearer(project, { id }).returning();
    const scenesOf = { firstSceneId: null, lastSceneId: null };
    expect(row).toEqual({ id, projectId, termId, characterId, ...scenesOf });
  });

  test('scene_narrators, of a scene whose narrator nobody has said', async () => {
    const project = await newTitled();
    const { projectId, sceneId } = project;
    const id = await newFact(db, projectId, 'narrator');
    const [row] = await insertNarrator(project, id).returning();
    expect(row).toEqual({
      id,
      projectId,
      kind: 'narrator',
      sceneId,
      person: null,
      characterId: null,
      humanFields: [],
    });
  });
});

describe('a bearer of a term', () => {
  test('of a stretch has its first scene and its last, not one of them', async () => {
    const { sceneId } = own;
    for (const values of [{ firstSceneId: sceneId }, { lastSceneId: sceneId }]) {
      expect(await sqlState(insertBearer(own, values))).toBe(CHECK_VIOLATION);
    }
  });

  test('is there once for the whole game, beside another of the term and of another term', async () => {
    const project = await newTitled();
    const { projectId } = project;
    expect(await sqlState(insertBearer(project))).toBe('ok');
    expect(await sqlState(insertBearer(project))).toBe(UNIQUE_VIOLATION);
    const characterId = await newCard(projectId);
    expect(await sqlState(insertBearer(project, { characterId }))).toBe('ok');
    const termId = await newTitle(projectId);
    expect(await sqlState(insertBearer(project, { termId }))).toBe('ok');
  });

  test('is there once in a stretch, and in each of two that differ by one end', async () => {
    const project = await newTitled();
    const { sceneId, laterSceneId } = project;
    const stretches = [
      { firstSceneId: sceneId, lastSceneId: laterSceneId },
      { firstSceneId: sceneId, lastSceneId: sceneId },
      { firstSceneId: laterSceneId, lastSceneId: laterSceneId },
    ];
    for (const stretch of stretches) {
      expect(await sqlState(insertBearer(project, stretch))).toBe('ok');
      expect(await sqlState(insertBearer(project, stretch))).toBe(UNIQUE_VIOLATION);
    }
  });
});

describe('a narrator', () => {
  test('tells in one of the three persons, or in none yet', async () => {
    const project = await newTitled();
    for (const person of [...narratorPerson.options, null]) {
      const sceneId = await newScene(project.projectId);
      expect(await narratorState(project, { sceneId, person })).toBe('ok');
    }
    expect(await narratorState(own, { person: NOT_A_WORD })).toBe(CHECK_VIOLATION);
  });

  test('is a character only in the first person', async () => {
    const project = await newTitled();
    const { characterId } = project;
    for (const person of ['second', 'third', null] as const) {
      expect(await narratorState(project, { characterId, person })).toBe(CHECK_VIOLATION);
    }
    expect(await narratorState(project, { characterId, person: 'first' })).toBe('ok');
  });

  test('is one in a scene, and another scene has its own', async () => {
    const project = await newTitled();
    expect(await narratorState(project)).toBe('ok');
    expect(await narratorState(project)).toBe(UNIQUE_VIOLATION);
    expect(await narratorState(project, { sceneId: project.laterSceneId })).toBe('ok');
  });

  test('has a head row, and one of his own kind', async () => {
    expect(await sqlState(insertNarrator(own, randomUUIDv7()))).toBe(FOREIGN_KEY_VIOLATION);
    const id = await newFact(db, own.projectId, 'term');
    expect(await sqlState(insertNarrator(own, id))).toBe(FOREIGN_KEY_VIOLATION);
    // Nor does he take the kind of that head row for his own.
    const ofTerm = insertNarrator(own, id, { kind: 'term' as never });
    expect(await sqlState(ofTerm)).toBe(CHECK_VIOLATION);
  });

  test("has a list of a human's fields and nothing else for it", async () => {
    expect(await narratorState(own, { humanFields: NOT_A_LIST })).toBe(CHECK_VIOLATION);
  });
});

test("the forms of a term's translation stand by their names, and no other way", async () => {
  const { projectId, termId } = await newTitled();
  const insertForms = (forms: Record<string, string>) =>
    db.insert(termTranslations).values({ projectId, termId, language: LANGUAGE, forms });
  expect(await sqlState(insertForms(NOT_AN_OBJECT))).toBe(CHECK_VIOLATION);
  const [row] = await insertForms({ male: '도련님', female: '아가씨' }).returning();
  expect(row).toMatchObject({ target: null, forms: { male: '도련님', female: '아가씨' } });
});

test('a card of a role has no gender, whatever the word', async () => {
  const { projectId } = await newTitled();
  const insertRole = async (word: (typeof gender.options)[number] | null) => {
    const id = await newFact(db, projectId, 'character');
    const card = { id, projectId, sourceName: `role ${word}`, isRole: true, gender: word };
    return await sqlState(db.insert(characters).values(card));
  };
  for (const word of gender.options) {
    expect(await insertRole(word)).toBe(CHECK_VIOLATION);
  }
  expect(await insertRole(null)).toBe('ok');
});

describe("a row that names a row of another project's is refused", () => {
  test.each<[string, () => Promise<string>]>([
    ['term_bearers.term_id', () => sqlState(insertBearer(own, { termId: other.termId }))],
    [
      'term_bearers.character_id',
      () => sqlState(insertBearer(own, { characterId: other.characterId })),
    ],
    [
      'term_bearers.first_scene_id',
      () => sqlState(insertBearer(own, { firstSceneId: other.sceneId, lastSceneId: own.sceneId })),
    ],
    [
      'term_bearers.last_scene_id',
      () => sqlState(insertBearer(own, { firstSceneId: own.sceneId, lastSceneId: other.sceneId })),
    ],
    ['scene_narrators.scene_id', () => narratorState(own, { sceneId: other.sceneId })],
    [
      'scene_narrators.character_id',
      () => narratorState(own, { person: 'first', characterId: other.characterId }),
    ],
  ])('%s', async (_name, state) => {
    expect(await state()).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('deletes', () => {
  test("a term's head row takes its bearers with it, and leaves those of another term", async () => {
    const project = await newTitled();
    const { projectId, termId, sceneId } = project;
    const keptTermId = await newTitle(projectId);
    await insertBearer(project);
    await insertBearer(project, { firstSceneId: sceneId, lastSceneId: sceneId });
    await insertBearer(project, { termId: keptTermId });
    expect(await sqlState(deleteFact(termId))).toBe('ok');
    const left = db
      .select({ termId: termBearers.termId })
      .from(termBearers)
      .where(eq(termBearers.projectId, projectId));
    expect(await left).toEqual([{ termId: keptTermId }]);
  });

  test("a narrator's head row takes him with it", async () => {
    const project = await newTitled();
    const id = await newFact(db, project.projectId, 'narrator');
    await insertNarrator(project, id);
    expect(await sqlState(deleteFact(id))).toBe('ok');
    expect(await rowCounts(project.projectId)).toEqual({ heads: 2, bearers: 0, narrators: 0 });
  });

  test.each<[string, (project: TitledProject) => Promise<string>]>([
    ['bears a title', (project) => sqlState(insertBearer(project))],
    [
      'narrates a scene',
      (project) => narratorState(project, { person: 'first', characterId: project.characterId }),
    ],
  ])('a card that %s is not deleted', async (_name, use) => {
    const project = await newTitled();
    const { projectId, characterId } = project;
    expect(await use(project)).toBe('ok');
    const before = await rowCounts(projectId);
    expect(await sqlState(deleteFact(characterId))).toBe(FOREIGN_KEY_VIOLATION);
    const card = db.delete(characters).where(eq(characters.id, characterId));
    expect(await sqlState(card)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await rowCounts(projectId)).toEqual(before);
  });

  test('a project takes its bearers and narrators with it, and leaves those of another', async () => {
    const [deleted, kept] = [await newTitled(), await newTitled()];
    for (const project of [deleted, kept]) {
      const { characterId, sceneId, laterSceneId } = project;
      await insertBearer(project, { firstSceneId: sceneId, lastSceneId: laterSceneId });
      expect(await narratorState(project, { person: 'first', characterId })).toBe('ok');
    }
    const one = { heads: 3, bearers: 1, narrators: 1 };
    expect(await rowCounts(deleted.projectId)).toEqual(one);
    const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
    expect(await sqlState(deletion)).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual({ heads: 0, bearers: 0, narrators: 0 });
    expect(await rowCounts(kept.projectId)).toEqual(one);
  });
});
