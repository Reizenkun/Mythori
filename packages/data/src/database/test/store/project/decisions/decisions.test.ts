import { randomUUIDv7 } from 'node:crypto';
import { decisionQuestion, LANGUAGE_QUESTIONS } from '@mythori/shared/schemas/project/decisions.ts';
import type { DecisionQuestion } from '@mythori/shared/types/project/decisions.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { decisionLines, decisions } from '../../../../store/schema/project/decisions.ts';
import { facts } from '../../../../store/schema/project/facts.ts';
import { projectLanguages, projects } from '../../../../store/schema/project/projects.ts';
import type { Database } from '../../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  NOT_NULL_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../../sql-state.ts';
import { filledProject, LANGUAGE, newFact } from '../filled-project.ts';

type DecisionValues = Partial<typeof decisions.$inferInsert>;
type SubjectColumn = 'factId' | 'sceneId' | 'speakerId';

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
// No row has it.
const MISSING_UUID = randomUUIDv7();
// A language of one project alone, or of a project a test gives it to.
const OTHER_LANGUAGE = 'fr';
const SUBJECT_COLUMNS: SubjectColumn[] = ['factId', 'sceneId', 'speakerId'];
// What each question is asked about.
const SUBJECT_OF: Record<DecisionQuestion, SubjectColumn> = {
  speaker_card: 'speakerId',
  character_gender: 'factId',
  term_bearer: 'factId',
  scene_narrator: 'sceneId',
  character_name: 'factId',
  term_form: 'factId',
  term_translations: 'factId',
};

/** A project with one of each thing a decision may be about, and a line. */
interface AskedProject extends Record<SubjectColumn, string> {
  projectId: string;
  lineId: string;
}

let testDatabase: TestDatabase;
let db: Database;
let userId: string;
// Two projects no test adds a decision to, for the rows that are refused.
let own: AskedProject;
let other: AskedProject;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  ({ db, userId } = testDatabase);
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newAsked();
  other = await newAsked();
  await addOtherLanguage(other.projectId);
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function newAsked(): Promise<AskedProject> {
  const { projectId, sceneId, speakerId, lineId } = await filledProject(db, testDatabase);
  const factId = await newFact(db, projectId, 'term');
  return { projectId, factId, sceneId, speakerId, lineId };
}

async function addOtherLanguage(projectId: string): Promise<void> {
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: userId });
}

function isOfLanguage(question: DecisionQuestion): boolean {
  return LANGUAGE_QUESTIONS.some((ofLanguage) => ofLanguage === question);
}

/** The three columns of a subject and the language, as the question asks for them. */
function askedOf(project: AskedProject, question: DecisionQuestion) {
  const column = SUBJECT_OF[question];
  const language = isOfLanguage(question) ? LANGUAGE : null;
  return { factId: null, sceneId: null, speakerId: null, [column]: project[column], language };
}

// The insert below gives only the fields the question requires, and takes others to change.
function insertDecision(
  project: AskedProject,
  question: DecisionQuestion,
  values: DecisionValues = {},
) {
  const { projectId } = project;
  const required = { id: randomUUIDv7(), question, ...askedOf(project, question) };
  return db.insert(decisions).values({ projectId, ...required, ...values });
}

function sqlStateOf(
  project: AskedProject,
  question: DecisionQuestion,
  values: DecisionValues = {},
): Promise<string> {
  return sqlState(insertDecision(project, question, values));
}

/** Makes an open decision of the project: its id. */
async function newDecision(project: AskedProject, question: DecisionQuestion): Promise<string> {
  const id = randomUUIDv7();
  await insertDecision(project, question, { id });
  return id;
}

function insertLine(
  { projectId, lineId }: AskedProject,
  decisionId: string,
  values: Partial<typeof decisionLines.$inferInsert> = {},
) {
  return db.insert(decisionLines).values({ projectId, decisionId, lineId, ...values });
}

function settled(): DecisionValues {
  return { state: 'settled', closedAt: new Date() };
}

function kept(): DecisionValues {
  return { state: 'kept', closedAt: new Date(), closedBy: userId };
}

/** How many rows each table of this file holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  return {
    decisions: await db.$count(decisions, eq(decisions.projectId, projectId)),
    lines: await db.$count(decisionLines, eq(decisionLines.projectId, projectId)),
  };
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  test.each(decisionQuestion.options)('decisions, asked as %s', async (question) => {
    const project = await newAsked();
    const id = randomUUIDv7();
    const [row] = await insertDecision(project, question, { id }).returning();
    expect(row).toEqual({
      id,
      projectId: project.projectId,
      question,
      ...askedOf(project, question),
      subjectId: project[SUBJECT_OF[question]],
      state: 'open',
      openedAt: expect.any(Date),
      closedAt: null,
      settledVersion: null,
      closedBy: null,
    });
  });

  test('decision_lines', async () => {
    const project = await newAsked();
    const { projectId, lineId } = project;
    const decisionId = await newDecision(project, 'term_bearer');
    const [row] = await insertLine(project, decisionId).returning();
    expect(row).toEqual({ projectId, decisionId, lineId });
  });
});

describe('a question is asked about the one thing it is of', () => {
  test('a question outside the list is refused', async () => {
    // About a fact and in no language, as an original's question is: only the list can refuse it.
    const decision = sqlStateOf(own, 'term_bearer', { question: NOT_A_WORD });
    expect(await decision).toBe(CHECK_VIOLATION);
  });

  test.each(decisionQuestion.options)('%s: of nothing, or of another thing', async (question) => {
    const column = SUBJECT_OF[question];
    const ofNothing = sqlStateOf(own, question, { [column]: null });
    expect(await ofNothing).toBe(NOT_NULL_VIOLATION);
    for (const wrong of SUBJECT_COLUMNS.filter((name) => name !== column)) {
      const beside = { [wrong]: own[wrong] };
      expect(await sqlStateOf(own, question, beside)).toBe(CHECK_VIOLATION);
      const instead = { ...beside, [column]: null };
      expect(await sqlStateOf(own, question, instead)).toBe(CHECK_VIOLATION);
    }
  });

  test.each(decisionQuestion.options)('%s: in a language, or in none', async (question) => {
    const language = isOfLanguage(question) ? null : LANGUAGE;
    expect(await sqlStateOf(own, question, { language })).toBe(CHECK_VIOLATION);
  });
});

describe('a decision is closed in one of two ways, and tells how', () => {
  const question = 'term_translations';

  test.each<[string, DecisionQuestion, () => DecisionValues]>([
    // With what a closed one has, which no other check refuses: only the list can.
    ['a state outside the list', question, () => ({ state: NOT_A_WORD, closedAt: new Date() })],
    ['an open one with a moment it was closed at', question, () => ({ closedAt: new Date() })],
    ['a settled one with none', question, () => ({ state: 'settled' })],
    ['an open one with a version that settled it', question, () => ({ settledVersion: 1 })],
    ['a kept one with such a version', question, () => ({ ...kept(), settledVersion: 1 })],
    ['a settled one of version 0', question, () => ({ ...settled(), settledVersion: 0 })],
    ['an open one with who kept it', question, () => ({ closedBy: userId })],
    ['a settled one with who kept it', question, () => ({ ...settled(), closedBy: userId })],
    ['a kept one that names nobody', question, () => ({ ...kept(), closedBy: null })],
    ['a kept one of the original', 'term_bearer', kept],
    ['a kept one of a name', 'character_name', kept],
    ['a kept one of a form', 'term_form', kept],
  ])('%s is refused', async (_name, asked, values) => {
    expect(await sqlStateOf(own, asked, values())).toBe(CHECK_VIOLATION);
  });

  test.each<[string, () => DecisionValues]>([
    ['settled by a change of the facts', () => ({ ...settled(), settledVersion: 1 })],
    ['found settled by a check', settled],
    ['kept by a human', kept],
  ])('one %s is taken', async (_name, values) => {
    expect(await sqlStateOf(await newAsked(), question, values())).toBe('ok');
  });
});

describe('a question stands once', () => {
  test.each(['term_bearer', 'speaker_card', 'scene_narrator', 'term_form'] as const)(
    '%s: a second is refused until the first is settled',
    async (question) => {
      const project = await newAsked();
      const id = await newDecision(project, question);
      expect(await sqlStateOf(project, question)).toBe(UNIQUE_VIOLATION);
      await db.update(decisions).set(settled()).where(eq(decisions.id, id));
      expect(await sqlStateOf(project, question)).toBe('ok');
      expect(await sqlStateOf(project, question)).toBe(UNIQUE_VIOLATION);
      // Those settled before are no hindrance to each other.
      expect(await sqlStateOf(project, question, settled())).toBe('ok');
    },
  );

  test('one that a human kept is not asked again', async () => {
    const project = await newAsked();
    expect(await sqlStateOf(project, 'term_translations', kept())).toBe('ok');
    expect(await sqlStateOf(project, 'term_translations')).toBe(UNIQUE_VIOLATION);
  });

  test('beside it stand another question, another fact and another language', async () => {
    const project = await newAsked();
    const { projectId } = project;
    await addOtherLanguage(projectId);
    const factId = await newFact(db, projectId, 'term');
    for (const question of ['term_bearer', 'character_gender', 'term_form'] as const) {
      expect(await sqlStateOf(project, question)).toBe('ok');
      expect(await sqlStateOf(project, question, { factId })).toBe('ok');
    }
    expect(await sqlStateOf(project, 'term_translations')).toBe('ok');
    expect(await sqlStateOf(project, 'term_form', { language: OTHER_LANGUAGE })).toBe('ok');
  });
});

test('a line stands once in a decision, and in each of two', async () => {
  const project = await newAsked();
  const first = await newDecision(project, 'term_bearer');
  const second = await newDecision(project, 'term_form');
  expect(await sqlState(insertLine(project, first))).toBe('ok');
  expect(await sqlState(insertLine(project, first))).toBe(UNIQUE_VIOLATION);
  expect(await sqlState(insertLine(project, second))).toBe('ok');
});

describe('a row that names a row it may not is refused', () => {
  test.each<[string, () => Promise<string>]>([
    [
      "decisions.fact_id: another project's",
      () => sqlStateOf(own, 'term_bearer', { factId: other.factId }),
    ],
    [
      "decisions.scene_id: another project's",
      () => sqlStateOf(own, 'scene_narrator', { sceneId: other.sceneId }),
    ],
    [
      "decisions.speaker_id: another project's",
      () => sqlStateOf(own, 'speaker_card', { speakerId: other.speakerId }),
    ],
    [
      "decisions.language: another project's",
      () => sqlStateOf(own, 'term_form', { language: OTHER_LANGUAGE }),
    ],
    [
      'decisions.closed_by: no such user',
      () => sqlStateOf(own, 'term_translations', { ...kept(), closedBy: MISSING_UUID }),
    ],
  ])('%s', async (_name, state) => {
    expect(await state()).toBe(FOREIGN_KEY_VIOLATION);
  });

  test("decision_lines: a line or a decision of another project's", async () => {
    const [one, two] = [await newAsked(), await newAsked()];
    const ofOne = await newDecision(one, 'term_bearer');
    const ofTwo = await newDecision(two, 'term_bearer');
    const { lineId } = two;
    expect(await sqlState(insertLine(one, ofOne, { lineId }))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(insertLine(one, ofTwo))).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('deletes', () => {
  test('a decision takes its lines with it, and leaves those of another', async () => {
    const project = await newAsked();
    const { projectId } = project;
    const deletedId = await newDecision(project, 'term_bearer');
    const keptId = await newDecision(project, 'term_form');
    for (const id of [deletedId, keptId]) {
      await insertLine(project, id);
    }
    const deletion = db.delete(decisions).where(eq(decisions.id, deletedId));
    expect(await sqlState(deletion)).toBe('ok');
    const left = db
      .select({ decisionId: decisionLines.decisionId })
      .from(decisionLines)
      .where(eq(decisionLines.projectId, projectId));
    expect(await left).toEqual([{ decisionId: keptId }]);
  });

  test.each<[string, () => DecisionValues]>([
    ['open', () => ({})],
    ['kept', kept],
  ])('a fact with no history is not deleted under its decision: %s', async (_name, values) => {
    const project = await newAsked();
    await insertDecision(project, 'term_translations', values());
    const deletion = db.delete(facts).where(eq(facts.id, project.factId));
    expect(await sqlState(deletion)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await rowCounts(project.projectId)).toEqual({ decisions: 1, lines: 0 });
  });

  test('a project takes its decisions with it, and leaves those of another', async () => {
    const [deleted, left] = [await newAsked(), await newAsked()];
    for (const project of [deleted, left]) {
      for (const question of decisionQuestion.options) {
        await insertLine(project, await newDecision(project, question));
      }
    }
    const all = {
      decisions: decisionQuestion.options.length,
      lines: decisionQuestion.options.length,
    };
    expect(await rowCounts(deleted.projectId)).toEqual(all);
    const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
    expect(await sqlState(deletion)).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual({ decisions: 0, lines: 0 });
    expect(await rowCounts(left.projectId)).toEqual(all);
  });
});
