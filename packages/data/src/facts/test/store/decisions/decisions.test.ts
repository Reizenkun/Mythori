import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { characters, factChangeLines } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact } from '../../../store/change.ts';
import { checkFacts } from '../../../store/decisions/check.ts';
import { openDecisionsIn } from '../../../store/decisions/decisions.ts';
import type { Found } from '../../../types/decisions.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';
import { askedProject, keepTerm, storedDecisions } from '../../projects/asked-project.ts';
import { projectWithLines } from '../../projects/project-with-lines.ts';

type Card = Extract<FactWrite, { fact: 'character' }>['set'];
type Narrator = Extract<FactWrite, { fact: 'narrator' }>['set'];
type Term = Extract<FactWrite, { fact: 'term' }>['set'];
type Asked = Awaited<ReturnType<typeof askedProject>>;
type Ids = Awaited<ReturnType<typeof projectWithLines>>['ids'];
type DecisionRow = Awaited<ReturnType<typeof storedDecisions>>[number];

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

const newAsked = () => askedProject(database);
const decisionRows = (projectId: string) => storedDecisions(db, projectId);

function open(projectId: string, found: readonly Found[]): Promise<number> {
  return db.transaction((transaction) => openDecisionsIn(transaction, projectId, found));
}

/** Such a project with a decision open for each of its questions. */
async function newOpened(): Promise<Asked> {
  const asked = await newAsked();
  expect(await open(asked.projectId, Object.values(asked.questions))).toBe(5);
  return asked;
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

describe('questions a check found', () => {
  test('get an open decision each, with its lines; a name has one for each language', async () => {
    const { projectId, questions } = await newAsked();
    expect(await open(projectId, Object.values(questions))).toBe(5);
    const rows = await decisionRows(projectId);
    expect(rows).toHaveLength(5);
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
    await keepTerm(database, asked);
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
  const narrator = (sent: (asked: Asked) => Narrator) => (asked: Asked) =>
    asked.changeOf({ fact: 'narrator', sceneId: asked.sceneId, set: sent(asked) });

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
    ['a narrator in the third person', narrator(() => ({ person: 'third' })), ['narrator']],
    [
      'a narrator who is a character',
      narrator(({ cardId }) => ({ person: 'first', characterId: cardId })),
      ['narrator'],
    ],
    [
      'a narrator who is none of the characters',
      narrator(() => ({ person: 'first', characterId: null })),
      ['narrator'],
    ],
    ['a narrator of whom he says no more', narrator(() => ({ person: 'first' })), []],
    ['a narrator he leaves open', narrator(() => ({ person: null })), []],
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
    const keptId = await keepTerm(database, asked);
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

describe('the questions about a title', () => {
  /** A project into two languages, checked after the changes of its title. */
  async function checkedTitle(changes: (ids: Ids) => FactWrite[]) {
    const project = await projectWithLines(database);
    const { projectId, ids, changeOf } = project;
    await project.addOtherLanguage();
    for (const write of changes(ids)) {
      expect(await changeFact(db, changeOf(write))).toMatchObject({ kind: 'changed' });
    }
    expect(await checkFacts(db, projectId)).toMatchObject({ kind: 'checked' });
    return {
      ids,
      /** The user's change of the title: how many questions it settled. */
      settledBy: async (set: Term, language = LANGUAGE) => {
        const write: FactWrite = { fact: 'term', id: ids.term, set };
        const outcome = await changeFact(db, changeOf(write, language));
        return outcome.kind === 'changed' ? outcome.settled : outcome;
      },
      asked: async () =>
        (await decisionRows(projectId))
          .filter(({ factId }) => factId === ids.term)
          .map(({ question, language, state }) => `${question} ${language}: ${state}`)
          .sort(),
    };
  }

  test('who bears it is settled by the first who does', async () => {
    const { ids, settledBy, asked } = await checkedTitle(({ term }) => [
      { fact: 'term', id: term, set: { termKind: 'person' } },
    ]);
    expect(await asked()).toEqual(['term_bearer null: open']);
    expect(await settledBy({ bearers: [{ characterId: ids.card }] })).toBe(1);
    expect(await asked()).toEqual(['term_bearer null: settled']);
  });

  test('who bears it is settled by the word that none of the characters does, for good', async () => {
    const { projectId, ids, changeOf, keptLines } = await projectWithLines(database);
    const change = (set: Term) => changeFact(db, changeOf({ fact: 'term', id: ids.term, set }));
    const ofBearer = async () =>
      (await decisionRows(projectId)).filter(({ question }) => question === 'term_bearer');
    await change({ termKind: 'person' });
    await checkFacts(db, projectId);
    expect(await ofBearer()).toMatchObject([{ factId: ids.term, state: 'open' }]);
    const linesBefore = await keptLines();

    const none = { bearers: [] };
    expect(await change(none)).toMatchObject({
      kind: 'changed',
      version: 3,
      changes: [{ factId: ids.term, language: null, before: none, after: none }],
      lines: 0,
      settled: 1,
    });
    const settled = await ofBearer();
    expect(settled).toMatchObject([{ state: 'settled', settledVersion: 3 }]);
    expect(await keptLines()).toBe(linesBefore);
    const { terms, changes } = await factRows(db, projectId);
    const marked = { id: ids.term, humanFields: ['termKind', 'bearers'] };
    expect(terms).toContainEqual(expect.objectContaining(marked));
    expect(changes.at(-1)).toMatchObject({ version: 3, before: none, after: none });

    expect(await change(none)).toEqual({ kind: 'unchanged' });
    expect(await checkFacts(db, projectId)).toMatchObject({ kind: 'checked', opened: 0 });

    const named = { bearers: [{ characterId: ids.card }] };
    expect(await change(named)).toMatchObject({ kind: 'changed', version: 4, settled: 0 });
    const { termBearers } = await factRows(db, projectId);
    expect(termBearers).toMatchObject([{ termId: ids.term, characterId: ids.card }]);
    expect(await checkFacts(db, projectId)).toMatchObject({ kind: 'checked' });
    expect(await ofBearer()).toEqual(settled);
  });

  test('its forms are settled in each language by itself, once every gender has one', async () => {
    const { settledBy, asked } = await checkedTitle(({ term, card, otherCard }) => {
      const bearers = [{ characterId: card }, { characterId: otherCard }];
      return [
        { fact: 'character', id: otherCard, set: { gender: 'male' } },
        { fact: 'term', id: term, set: { termKind: 'person', bearers } },
      ];
    });
    expect(await asked()).toEqual(['term_form fr: open', 'term_form ko: open']);
    expect(await settledBy({ forms: { female: '여선장' } })).toBe(0);
    expect(await settledBy({ forms: { male: '선장' } })).toBe(1);
    expect(await asked()).toEqual(['term_form fr: open', 'term_form ko: settled']);
    const both = { female: 'la capitaine', male: 'le capitaine' };
    expect(await settledBy({ forms: both }, OTHER_LANGUAGE)).toBe(1);
    expect(await asked()).toEqual(['term_form fr: settled', 'term_form ko: settled']);
  });

  test('all are settled when it is a word for a person no more', async () => {
    const { settledBy, asked } = await checkedTitle(({ term, card }) => [
      {
        fact: 'term',
        id: term,
        set: { termKind: 'person', bearers: [{ characterId: card }] },
      },
    ]);
    expect(await settledBy({ termKind: 'place' })).toBe(2);
    expect(await asked()).toEqual(['term_form fr: settled', 'term_form ko: settled']);
  });
});
