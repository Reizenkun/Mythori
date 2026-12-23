import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import {
  characters,
  decisionLines,
  decisions,
  factChangeLines,
  projectLanguages,
  speakers,
} from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { buildTestProject } from '../../../../test-project/index.ts';
import { changeFact } from '../../../store/change.ts';
import { createFactsIn } from '../../../store/create.ts';
import { openDecisionsIn } from '../../../store/decisions/decisions.ts';
import type { Found } from '../../../types/decisions.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';
import { humanChange } from '../../human-changes.ts';
import { LANGUAGE, newCharacter, newFacts, newTerm, OTHER_LANGUAGE } from '../../new-facts.ts';

type Card = Extract<FactWrite, { fact: 'character' }>['set'];
type Asked = Awaited<ReturnType<typeof newAsked>>;
type DecisionRow = Awaited<ReturnType<typeof decisionRows>>[number];

const GUEST = '客';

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

/** Every question the facts of the project below leave open, with the lines each is about. */
function questionsOf(cardId: string, guestId: string, lineIds: readonly string[]) {
  const ofCard = { subject: { factId: cardId }, lineIds: lineIds.slice(0, 2) };
  const ofGuest = { subject: { speakerId: guestId }, lineIds: lineIds.slice(2) };
  return {
    gender: { question: 'character_gender', ...ofCard, language: null },
    name: { question: 'character_name', ...ofCard, language: LANGUAGE },
    otherName: { question: 'character_name', ...ofCard, language: OTHER_LANGUAGE },
    guest: { question: 'speaker_card', ...ofGuest, language: null },
  } satisfies Record<string, Found>;
}

/**
 * A project of the test's own into two languages, with three lines and facts of version 1: a card
 * that says neither a gender nor a name, and a term. One of the two who speak has no card.
 */
async function newAsked() {
  const lines = [{ speaker: 'ミナ' }, { source: 'ミナが来た。' }, { speaker: GUEST }];
  const built = await buildTestProject(db, database, { language: LANGUAGE, scenes: [lines] });
  const { id: projectId, scenes } = built;
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: userId });
  const [card, term] = [newCharacter({ sourceName: 'ミナ' }), newTerm({ target: '항구' })];
  const facts = newFacts(projectId, { characters: [card], terms: [term] });
  const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
  expect(made).toEqual({ kind: 'created', version: 1 });
  const [guest] = await db
    .select({ id: speakers.id })
    .from(speakers)
    .where(and(eq(speakers.projectId, projectId), eq(speakers.designation, GUEST)));
  const lineIds = scenes[0]?.lineIds;
  if (guest === undefined || lineIds === undefined) {
    throw new Error('the project of the test lacks its guest or its lines');
  }
  const source = { changedBy: 'human', authorId: userId } as const;
  /** The user's change of a fact, sent with the first language when no other is given. */
  const changeOf = (write: FactWrite, language = LANGUAGE): FactChange =>
    humanChange(write, { projectId, source, language });
  return {
    projectId,
    cardId: card.id,
    termId: term.id,
    lineIds,
    questions: questionsOf(card.id, guest.id, lineIds),
    changeOf,
    cardChange: (set: Card, language = LANGUAGE): FactChange =>
      changeOf({ fact: 'character', id: card.id, set }, language),
  };
}

function open(projectId: string, found: readonly Found[]): Promise<number> {
  return db.transaction((transaction) => openDecisionsIn(transaction, projectId, found));
}

/** Such a project with a decision open for each of its questions. */
async function newOpened(): Promise<Asked> {
  const asked = await newAsked();
  expect(await open(asked.projectId, Object.values(asked.questions))).toBe(4);
  return asked;
}

/** Every decision of the project as it is stored, with its lines. */
async function decisionRows(projectId: string) {
  const rows = await db
    .select()
    .from(decisions)
    .where(eq(decisions.projectId, projectId))
    .orderBy(asc(decisions.id));
  const lines = await db
    .select()
    .from(decisionLines)
    .where(eq(decisionLines.projectId, projectId))
    .orderBy(asc(decisionLines.lineId));
  return rows.map((row) => {
    const ofRow = lines.filter(({ decisionId }) => decisionId === row.id);
    return { ...row, lineIds: ofRow.map(({ lineId }) => lineId) };
  });
}

function asks(row: DecisionRow, { question, subject, language }: Found): boolean {
  const [subjectId] = Object.values(subject);
  return row.question === question && row.subjectId === subjectId && row.language === language;
}

/** The rows as they are once the version of the facts has answered the questions. */
function settledBy(version: number, rows: DecisionRow[], answered: readonly Found[]) {
  const settled = { state: 'settled', closedAt: expect.any(Date), settledVersion: version };
  return rows.map((row) =>
    answered.some((question) => asks(row, question)) ? { ...row, ...settled } : row,
  );
}

/** Closes a question of the term as a human who keeps its two translations: the decision's id. */
async function keepTerm({ projectId, termId, lineIds }: Asked): Promise<string> {
  const id = randomUUIDv7();
  const asked = { question: 'term_translations', factId: termId, language: LANGUAGE } as const;
  const kept = { state: 'kept', closedAt: new Date(), closedBy: userId } as const;
  await db.insert(decisions).values({ id, projectId, ...asked, ...kept });
  await db
    .insert(decisionLines)
    .values(lineIds.slice(0, 1).map((lineId) => ({ projectId, decisionId: id, lineId })));
  return id;
}

describe('questions a check found', () => {
  test('get an open decision each, with its lines; a name has one for each language', async () => {
    const { projectId, questions } = await newAsked();
    expect(await open(projectId, Object.values(questions))).toBe(4);
    const rows = await decisionRows(projectId);
    expect(rows).toHaveLength(4);
    for (const { question, subject, language, lineIds } of Object.values(questions)) {
      expect(rows).toContainEqual({
        id: expect.any(String),
        projectId,
        question,
        factId: null,
        sceneId: null,
        speakerId: null,
        ...subject,
        subjectId: Object.values(subject)[0],
        language,
        state: 'open',
        openedAt: expect.any(Date),
        closedAt: null,
        settledVersion: null,
        closedBy: null,
        lineIds: lineIds.toSorted(),
      });
    }
  });

  test('found again open none: the open one has the lines found now, the rest stays', async () => {
    const [asked, other] = [await newOpened(), await newOpened()];
    const { projectId, questions } = asked;
    const [before, ofOther] = [await decisionRows(projectId), await decisionRows(other.projectId)];
    const lineIds = asked.lineIds.slice(1);
    expect(await open(projectId, [{ ...questions.gender, lineIds }])).toBe(0);
    expect(await decisionRows(projectId)).toEqual(
      before.map((row) =>
        asks(row, questions.gender) ? { ...row, lineIds: lineIds.toSorted() } : row,
      ),
    );
    expect(await decisionRows(other.projectId)).toEqual(ofOther);
  });

  test('are not asked again when a human kept the facts as they are', async () => {
    const asked = await newAsked();
    const { projectId, termId, lineIds } = asked;
    await keepTerm(asked);
    const before = await decisionRows(projectId);
    // Typed over: no code asks the one question that can be kept yet.
    const question = 'term_translations' as never;
    const found = { question, subject: { factId: termId }, language: LANGUAGE, lineIds };
    expect(await open(projectId, [found])).toBe(0);
    expect(await decisionRows(projectId)).toEqual(before);
  });

  test('get a new decision when the earlier one is settled, and that one stays', async () => {
    const { projectId, questions, cardChange } = await newOpened();
    await changeFact(db, cardChange({ gender: 'female' }));
    await changeFact(db, cardChange({ gender: null }));
    const before = await decisionRows(projectId);
    expect(await open(projectId, [questions.gender])).toBe(1);
    const after = await decisionRows(projectId);
    expect(after).toEqual(expect.arrayContaining(before));
    const ofGender = after.filter((row) => asks(row, questions.gender));
    expect(ofGender.map(({ state }) => state).sort()).toEqual(['open', 'settled']);
  });

  test('are those of the call, whatever the caller changes before its end', async () => {
    const { projectId, questions, lineIds } = await newAsked();
    const { gender, guest, name } = questions;
    const given: Found[] = [structuredClone(gender), guest];
    const opened = await db.transaction((transaction) => {
      const opening = openDecisionsIn(transaction, projectId, given);
      given[0]?.lineIds.push(...lineIds.slice(2));
      given.pop();
      given.push(name);
      return opening;
    });
    expect(opened).toBe(2);
    const rows = await decisionRows(projectId);
    expect(rows).toHaveLength(2);
    for (const question of [gender, guest]) {
      const row = rows.find((decision) => asks(decision, question));
      expect(row?.lineIds).toEqual(question.lineIds.toSorted());
    }
  });
});

describe("a human's change of a fact", () => {
  const card = (set: Card, language?: string) => (asked: Asked) => asked.cardChange(set, language);

  test.each<[string, (asked: Asked) => FactChange, (keyof Asked['questions'])[]]>([
    ['a gender', card({ gender: 'female' }), ['gender']],
    ['a gender the game does not show', card({ gender: 'not_shown' }), ['gender']],
    ['that the card is a role, not one person', card({ isRole: true }), ['gender']],
    ['a gender, sent with the second language', card({ gender: 'other' }, 'fr'), ['gender']],
    ['a name in the first language', card({ name: '미나' }), ['name']],
    ['a name in the second language', card({ name: 'Mina' }, OTHER_LANGUAGE), ['otherName']],
    ['a gender and a name', card({ gender: 'female', name: '미나' }), ['gender', 'name']],
    ['a description', card({ description: 'Sleeps late.' }), []],
    ['a gender he leaves empty', card({ gender: null }), []],
    [
      "a term's translation",
      ({ changeOf, termId }) => changeOf({ fact: 'term', id: termId, set: { target: '포구' } }),
      [],
    ],
  ])('settles what it answers and nothing else: %s', async (_name, changeOf, answered) => {
    const [asked, other] = [await newOpened(), await newOpened()];
    const { projectId, questions } = asked;
    const [before, ofOther] = [await decisionRows(projectId), await decisionRows(other.projectId)];
    const outcome = await changeFact(db, changeOf(asked));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, settled: answered.length });
    const settled = settledBy(
      2,
      before,
      answered.map((name) => questions[name]),
    );
    expect(await decisionRows(projectId)).toEqual(settled);
    expect(await decisionRows(other.projectId)).toEqual(ofOther);
  });

  test('that confirms the value a model set settles the question it answers', async () => {
    const { projectId, cardId, questions, cardChange } = await newOpened();
    await db.update(characters).set({ gender: 'female' }).where(eq(characters.id, cardId));
    const before = await decisionRows(projectId);
    const outcome = await changeFact(db, cardChange({ gender: 'female' }));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, settled: 1 });
    expect(await decisionRows(projectId)).toEqual(settledBy(2, before, [questions.gender]));
  });

  test('that empties the fact again opens nothing, and what was settled stays so', async () => {
    const { projectId, cardChange } = await newOpened();
    await changeFact(db, cardChange({ gender: 'female' }));
    const before = await decisionRows(projectId);
    const outcome = await changeFact(db, cardChange({ gender: null }));
    expect(outcome).toMatchObject({ kind: 'changed', version: 3, settled: 0 });
    expect(await decisionRows(projectId)).toEqual(before);
  });

  test('leaves the decision of a human who kept the facts as they are', async () => {
    const asked = await newOpened();
    const { projectId, termId, changeOf, cardChange } = asked;
    const keptId = await keepTerm(asked);
    const keptRows = async () => (await decisionRows(projectId)).filter((row) => row.id === keptId);
    const before = await keptRows();
    expect(before).toMatchObject([{ state: 'kept', closedBy: userId, settledVersion: null }]);
    const ofTerm = changeOf({ fact: 'term', id: termId, set: { target: '포구' } });
    expect(await changeFact(db, ofTerm)).toMatchObject({ kind: 'changed', settled: 0 });
    const ofCard = cardChange({ gender: 'female' });
    expect(await changeFact(db, ofCard)).toMatchObject({ kind: 'changed', settled: 1 });
    expect(await keptRows()).toEqual(before);
  });

  test('that changes nothing or is refused settles none', async () => {
    const { projectId, cardId, cardChange, changeOf } = await newOpened();
    // The gender is there and is the human's: a change that is made would settle its question.
    await db
      .update(characters)
      .set({ gender: 'female', humanFields: ['gender'] })
      .where(eq(characters.id, cardId));
    const before = await decisionRows(projectId);
    const outcomes: [FactChange, object][] = [
      [cardChange({ gender: 'female' }), { kind: 'unchanged' }],
      [cardChange({ name: ' ' }), { kind: 'refused', reason: 'value_refused' }],
      [cardChange({ name: 'Mina' }, 'de'), { kind: 'refused', reason: 'language_not_in_project' }],
      [
        changeOf({ fact: 'term', id: cardId, set: { target: '포구' } }),
        { kind: 'refused', reason: 'not_found' },
      ],
    ];
    for (const [change, outcome] of outcomes) {
      expect(await changeFact(db, change)).toEqual(outcome);
    }
    expect(await decisionRows(projectId)).toEqual(before);
  });

  test('is taken back whole when the settling fails, and the failure is told', async () => {
    const { projectId, cardChange } = await newOpened();
    await changeFact(db, cardChange({ manner: 'curtly', name: '민아' }));
    const stateOf = async () => ({
      facts: await factRows(db, projectId),
      changeLines: await db
        .select()
        .from(factChangeLines)
        .where(eq(factChangeLines.projectId, projectId))
        .orderBy(asc(factChangeLines.changeId), asc(factChangeLines.lineId)),
      decisions: await decisionRows(projectId),
    });
    const before = await stateOf();
    expect(before.changeLines.length).toBeGreaterThan(0);
    await db.execute(sql`
      create function refuse_settling() returns trigger language plpgsql as $$
      begin
        raise exception 'the test refuses to settle';
      end $$`);
    try {
      await db.execute(
        sql.raw(`create trigger refuse_settling before update on decisions for each row
          when (old.project_id = '${projectId}') execute function refuse_settling()`),
      );
      const changing = changeFact(db, cardChange({ gender: 'female', name: '미나' }));
      await expect(changing).rejects.toHaveProperty('cause.message', 'the test refuses to settle');
    } finally {
      await db.execute(sql`drop function refuse_settling cascade`);
    }
    expect(await stateOf()).toEqual(before);
  });
});
