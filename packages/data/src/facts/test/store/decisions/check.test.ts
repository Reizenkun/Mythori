import { randomUUIDv7 } from 'node:crypto';
import type { DecisionQuestion } from '@mythori/shared/types/project/decisions.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Database, Transaction } from '../../../../database/index.ts';
import {
  characters,
  decisionLines,
  decisions,
  factChangeLines,
  factChanges,
  lines,
  projectLanguages,
  projects,
} from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../../test-database/index.ts';
import { buildTestProject } from '../../../../test-project/index.ts';
import { changeFact, changeFactIn } from '../../../store/change.ts';
import { checkFacts, readForCheck, reconcileIn } from '../../../store/decisions/check.ts';
import { foundIn } from '../../../tools/check.ts';
import { standing } from '../../../tools/standing.ts';
import type { FactWrite } from '../../../types/facts.ts';
import { askedProject, keepTerm, storedDecisions } from '../../projects/asked-project.ts';
import { projectWithLines } from '../../projects/project-with-lines.ts';

type Ids = Awaited<ReturnType<typeof projectWithLines>>['ids'];

const CHECKED_ALL = { kind: 'checked', opened: 5, settled: 0, open: 5 };

let database: TestDatabase;
let db: Database;
let userId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** The mark of the last check on the project's row. */
async function markOf(projectId: string) {
  const [mark] = await db
    .select({ version: projects.factsCheckedVersion, at: projects.factsCheckedAt })
    .from(projects)
    .where(eq(projects.id, projectId));
  return mark;
}

/** All a check writes of the project. */
async function writtenOf(projectId: string) {
  return { mark: await markOf(projectId), decisions: await storedDecisions(db, projectId) };
}

/** What a check of the project went by and what it found, as checkFacts has them. */
async function checkedAndFound(projectId: string) {
  const read = await readForCheck(db, projectId);
  if (read === null) {
    throw new Error('the project of the test is not there');
  }
  const { version, facts } = read;
  const found = await foundIn(standing(facts), facts, read.lines);
  return { checked: { version, languages: facts.languages }, found };
}

const NOTHING = { mark: { version: null, at: null }, decisions: [] };

describe('a check of the facts', () => {
  test('opens each question found with its lines, and marks the version it checked', async () => {
    const [asked, other] = [await askedProject(database), await askedProject(database)];
    const { projectId, questions } = asked;
    expect(await checkFacts(db, projectId)).toEqual(CHECKED_ALL);
    const written = await writtenOf(projectId);
    expect(written.mark).toEqual({ version: 1, at: expect.any(Date) });
    expect(written.decisions).toHaveLength(5);
    for (const { question, subject, language, lineIds } of Object.values(questions)) {
      const row = { question, ...subject, language, state: 'open', lineIds: lineIds.toSorted() };
      expect(written.decisions).toContainEqual(expect.objectContaining(row));
    }
    expect(await writtenOf(other.projectId)).toEqual(NOTHING);
  });

  test('made again changes nothing but the mark', async () => {
    const { projectId } = await askedProject(database);
    await checkFacts(db, projectId);
    const before = await storedDecisions(db, projectId);
    const longAgo = { factsCheckedVersion: 0, factsCheckedAt: new Date(0) };
    await db.update(projects).set(longAgo).where(eq(projects.id, projectId));
    expect(await checkFacts(db, projectId)).toEqual({ ...CHECKED_ALL, opened: 0 });
    const { mark, decisions: after } = await writtenOf(projectId);
    expect(after).toEqual(before);
    expect(mark?.version).toBe(1);
    expect(mark?.at?.getTime()).toBeGreaterThan(0);
  });

  test('leaves out removed and closed lines, and settles the questions left with none', async () => {
    const { projectId, lineIds, questions } = await askedProject(database);
    const [said = '', named = '', guests = ''] = lineIds;
    await checkFacts(db, projectId);
    const before = await storedDecisions(db, projectId);
    const isLine = (id: string) => eq(lines.id, id);
    await db.update(lines).set({ notTranslatedReason: 'key' }).where(isLine(named));
    await db
      .update(lines)
      .set({ removedInVersionId: lines.appearedInVersionId })
      .where(isLine(guests));
    const outcome = await checkFacts(db, projectId);
    expect(outcome).toEqual({ kind: 'checked', opened: 0, settled: 2, open: 3 });
    // No change of a fact answered them: they name no version.
    const settled = { state: 'settled', closedAt: expect.any(Date), settledVersion: null };
    const leftWithNone: string[] = [questions.guest.question, questions.narrator.question];
    expect(await storedDecisions(db, projectId)).toEqual(
      before.map((row) =>
        leftWithNone.includes(row.question) ? { ...row, ...settled } : { ...row, lineIds: [said] },
      ),
    );
  });

  test('settles what the facts lack no more, and asks it anew when they lack it again', async () => {
    const { projectId, cardId } = await askedProject(database);
    // By no change of a fact: that would settle the question itself.
    const setGender = (gender: 'female' | null) =>
      db.update(characters).set({ gender }).where(eq(characters.id, cardId));
    const ofGender = async () =>
      (await storedDecisions(db, projectId))
        .filter(({ question }) => question === 'character_gender')
        .map(({ state, settledVersion }) => ({ state, settledVersion }));
    await checkFacts(db, projectId);
    await setGender('female');
    expect(await checkFacts(db, projectId)).toMatchObject({ opened: 0, settled: 1, open: 4 });
    expect(await ofGender()).toEqual([{ state: 'settled', settledVersion: null }]);
    await setGender(null);
    expect(await checkFacts(db, projectId)).toMatchObject({ opened: 1, settled: 0, open: 5 });
    expect(await ofGender()).toHaveLength(2);
    expect(await ofGender()).toContainEqual({ state: 'open', settledVersion: null });
  });

  test('leaves a decision a human kept as it is', async () => {
    const asked = await askedProject(database);
    const { projectId } = asked;
    const keptId = await keepTerm(database, asked);
    const [kept] = await storedDecisions(db, projectId);
    expect(kept).toMatchObject({ id: keptId, state: 'kept' });
    expect(await checkFacts(db, projectId)).toEqual(CHECKED_ALL);
    expect(await checkFacts(db, projectId)).toEqual({ ...CHECKED_ALL, opened: 0 });
    expect(await storedDecisions(db, projectId)).toContainEqual(kept);
  });

  test.each<{
    name: string;
    question: DecisionQuestion;
    before: (ids: Ids) => FactWrite[];
    answer: (ids: Ids) => FactWrite;
  }>([
    {
      name: 'the gender of one with a title who narrates',
      question: 'character_gender',
      before: ({ otherCard, term, scene }) => [
        {
          fact: 'term',
          id: term,
          set: { termKind: 'person', bearers: [{ characterId: otherCard }] },
        },
        { fact: 'narrator', sceneId: scene, set: { person: 'first', characterId: otherCard } },
      ],
      answer: ({ otherCard }) => ({ fact: 'character', id: otherCard, set: { gender: 'male' } }),
    },
    {
      name: 'who bears a title',
      question: 'term_bearer',
      before: ({ term }) => [{ fact: 'term', id: term, set: { termKind: 'person' } }],
      answer: ({ term, card }) => {
        return { fact: 'term', id: term, set: { bearers: [{ characterId: card }] } };
      },
    },
    {
      name: 'the form of a title',
      question: 'term_form',
      before: ({ term, card }) => [
        { fact: 'term', id: term, set: { termKind: 'person', bearers: [{ characterId: card }] } },
      ],
      answer: ({ term }) => ({ fact: 'term', id: term, set: { forms: { female: '여선장' } } }),
    },
    {
      name: 'who narrates a scene',
      question: 'scene_narrator',
      before: () => [],
      answer: ({ scene }) => ({ fact: 'narrator', sceneId: scene, set: { person: 'third' } }),
    },
  ])('counts for a question the very lines its answer touches: $name', async (row) => {
    const { projectId, ids, changeOf } = await projectWithLines(database);
    const writes = row.before(ids);
    for (const write of writes) {
      expect(await changeFact(db, changeOf(write))).toMatchObject({ kind: 'changed' });
    }
    await checkFacts(db, projectId);
    const answer = row.answer(ids);
    const subjectId = answer.fact === 'narrator' ? answer.sceneId : answer.id;
    const isAsked = and(
      eq(decisions.projectId, projectId),
      eq(decisions.subjectId, subjectId),
      eq(decisions.question, row.question),
    );
    const asked = await db
      .select({ lineId: decisionLines.lineId })
      .from(decisionLines)
      .innerJoin(decisions, eq(decisions.id, decisionLines.decisionId))
      .where(isAsked)
      .orderBy(asc(decisionLines.lineId));
    const version = writes.length + 2;
    const outcome = await changeFact(db, changeOf(answer));
    expect(outcome).toMatchObject({ kind: 'changed', version, lines: asked.length, settled: 1 });
    const touched = await db
      .select({ lineId: factChangeLines.lineId })
      .from(factChangeLines)
      .innerJoin(factChanges, eq(factChanges.id, factChangeLines.changeId))
      .where(and(eq(factChanges.projectId, projectId), eq(factChanges.version, version)))
      .orderBy(asc(factChangeLines.lineId));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).toEqual(touched);
  });

  test('is refused for a project with no facts, and for one that is not there', async () => {
    const scenes = [[{ speaker: 'ミナ' }]];
    const { id: projectId } = await buildTestProject(db, database, { scenes });
    expect(await checkFacts(db, projectId)).toEqual({ kind: 'refused', reason: 'no_facts' });
    expect(await writtenOf(projectId)).toEqual(NOTHING);
    const refused = { kind: 'refused', reason: 'project_not_found' };
    expect(await checkFacts(db, randomUUIDv7())).toEqual(refused);
  });
});

describe('a check whose facts are no more when it comes to write', () => {
  const REFUSED = { kind: 'refused', reason: 'facts_changed' };
  type Asked = Awaited<ReturnType<typeof askedProject>>;

  test.each<[string, (asked: Asked) => PromiseLike<unknown>]>([
    ['a fact was changed', ({ cardChange }) => changeFact(db, cardChange({ gender: 'female' }))],
    [
      'a language was added',
      ({ projectId }) =>
        db.insert(projectLanguages).values({ projectId, language: 'de', addedBy: userId }),
    ],
  ])('is refused and writes nothing: %s', async (_, meanwhile) => {
    const asked = await askedProject(database);
    const { projectId } = asked;
    const { checked, found } = await checkedAndFound(projectId);
    await meanwhile(asked);
    const outcome = await db.transaction((transaction) =>
      reconcileIn(transaction, projectId, checked, found),
    );
    expect(outcome).toEqual(REFUSED);
    expect(await writtenOf(projectId)).toEqual(NOTHING);
  });

  test('is refused when it waited for the change that made them so', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const { projectId, cardChange } = await askedProject(database);
    const held = heldLock(db, (transaction) =>
      changeFactIn(transaction, cardChange({ gender: 'female' })),
    );
    let checking: ReturnType<typeof checkFacts> | undefined;
    try {
      expect(await held.locked).toMatchObject({ kind: 'changed', version: 2 });
      checking = checkFacts(db, projectId);
      await untilWaiting(held, checking);
      held.release();
      await held.done;
      expect(await checking).toEqual(REFUSED);
    } finally {
      held.release();
      await Promise.allSettled([held.done, checking]);
    }
    expect(await writtenOf(projectId)).toEqual(NOTHING);
  });
});

test('what a check writes is what it was given, though the caller changes it meanwhile', async () => {
  const { projectId, questions } = await askedProject(database);
  const { gender, guest } = questions;
  const checked = { version: 1, languages: ['fr', 'ko'] };
  const found = [structuredClone(gender)];
  const outcome = await db.transaction((transaction) => {
    const reconciling = reconcileIn(transaction, projectId, checked, found);
    checked.version = 7;
    checked.languages.pop();
    found[0]?.lineIds.pop();
    found.push(guest as never);
    return reconciling;
  });
  expect(outcome).toEqual({ kind: 'checked', opened: 1, settled: 0, open: 1 });
  expect(await writtenOf(projectId)).toMatchObject({
    mark: { version: 1 },
    decisions: [{ question: gender.question, lineIds: gender.lineIds.toSorted() }],
  });
});

// The hold outlasts the limit: a check with no limit would get the project and be made.
test('a check that cannot have the project within its limit is told it is busy, and writes nothing', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const { projectId } = await askedProject(database);
  const held = heldLock(db, async (transaction) => {
    const isTheProject = eq(projects.id, projectId);
    await transaction.select().from(projects).where(isTheProject).for('no key update');
  });
  let checking: ReturnType<typeof checkFacts> | undefined;
  try {
    await held.locked;
    checking = checkFacts(db, projectId);
    await untilWaiting(held, checking);
    expect(await checking).toEqual({ kind: 'refused', reason: 'project_busy' });
  } finally {
    held.release();
    await Promise.allSettled([held.done, checking]);
  }
  expect(await writtenOf(projectId)).toEqual(NOTHING);
});

test('a check reads in one snapshot, and no statement of it runs without a limit', async () => {
  const { projectId } = await askedProject(database);
  const begin = db.transaction.bind(db);
  const seen: unknown[] = [];
  const settings = async (transaction: Transaction) => {
    const { rows } = await transaction.execute(sql`select
      current_setting('transaction_isolation') as isolation,
      current_setting('transaction_read_only') as read_only,
      current_setting('statement_timeout') as statement,
      current_setting('lock_timeout') as lock`);
    seen.push(rows[0]);
  };
  const watched = vi.spyOn(db, 'transaction').mockImplementation((run, config) =>
    begin(async (transaction) => {
      const result = await run(transaction);
      await settings(transaction);
      return result;
    }, config),
  );
  try {
    expect(await checkFacts(db, projectId)).toEqual(CHECKED_ALL);
  } finally {
    watched.mockRestore();
  }
  expect(seen).toEqual([
    { isolation: 'repeatable read', read_only: 'on', statement: '1min', lock: '0' },
    { isolation: 'read committed', read_only: 'off', statement: '1min', lock: '5s' },
  ]);
});
