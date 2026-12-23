import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { projectLanguages } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { buildTestProject } from '../../../../test-project/index.ts';
import { changeFact } from '../../../store/change.ts';
import { createFactsIn } from '../../../store/create.ts';
import { checkFacts } from '../../../store/decisions/check.ts';
import { readDecisionGroups, readDecisionRows } from '../../../store/decisions/decisions-read.ts';
import type { DecisionWindow } from '../../../types/decisions.ts';
import { LANGUAGE, newCharacter, newFacts, OTHER_LANGUAGE } from '../../new-facts.ts';
import { askedProject, keepTerm, storedDecisions } from '../../projects/asked-project.ts';

const GUEST = '客';

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/**
 * A project whose facts were checked, into two languages. Of its two cards, neither with a gender,
 * one has a name in the first language and says a line that names the other. The other has none and
 * says two more. One more speaker has no card and says a line.
 */
async function checkedProject() {
  const lines = [
    { speaker: 'アキ', source: 'ハルが来た。' },
    { speaker: 'ハル' },
    { speaker: 'ハル' },
    { speaker: GUEST },
  ];
  const shape = { language: LANGUAGE, scenes: [lines] };
  const { id: projectId } = await buildTestProject(db, database, shape);
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: database.userId });
  const aki = newCharacter({ sourceName: 'アキ', name: '아키' });
  const haru = newCharacter({ sourceName: 'ハル' });
  const facts = newFacts(projectId, { characters: [aki, haru] });
  await db.transaction((transaction) => createFactsIn(transaction, facts));
  expect(await checkFacts(db, projectId)).toMatchObject({ kind: 'checked', open: 6 });
  return { projectId, aki, haru };
}

/** A window that holds every decision about the genders, with the names in the first language. */
function windowOf(projectId: string, values: Partial<DecisionWindow> = {}): DecisionWindow {
  const group = { question: 'character_gender', language: null } as const;
  return { projectId, ...group, viewLanguage: LANGUAGE, from: 0, to: 10, ...values };
}

describe('the groups of the open decisions', () => {
  test('are by question and language, and count a line of several decisions once', async () => {
    const { projectId } = await checkedProject();
    expect(await readDecisionGroups(db, projectId)).toEqual({
      factsVersion: 1,
      checkedVersion: 1,
      checkedAt: expect.any(Date),
      groups: [
        { question: 'speaker_card', language: null, open: 1, lines: 1 },
        // One is about the first three lines, the other about the first of them.
        { question: 'character_gender', language: null, open: 2, lines: 3 },
        { question: 'character_name', language: OTHER_LANGUAGE, open: 2, lines: 3 },
        { question: 'character_name', language: LANGUAGE, open: 1, lines: 3 },
      ],
    });
  });

  test('hold neither a settled decision nor a kept one, and tell the check from the facts', async () => {
    const asked = await askedProject(database);
    const { projectId, cardChange } = asked;
    await keepTerm(database, asked);
    await checkFacts(db, projectId);
    const outcome = await changeFact(db, cardChange({ gender: 'female' }));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, settled: 1 });
    expect(await readDecisionGroups(db, projectId)).toEqual({
      factsVersion: 2,
      checkedVersion: 1,
      checkedAt: expect.any(Date),
      groups: [
        { question: 'speaker_card', language: null, open: 1, lines: 1 },
        { question: 'scene_narrator', language: null, open: 1, lines: 1 },
        { question: 'character_name', language: OTHER_LANGUAGE, open: 1, lines: 2 },
        { question: 'character_name', language: LANGUAGE, open: 1, lines: 2 },
      ],
    });
  });

  test('are none for facts nobody has checked, and for a project that is not there', async () => {
    const { projectId } = await askedProject(database);
    const none = { checkedVersion: null, checkedAt: null, groups: [] };
    expect(await readDecisionGroups(db, projectId)).toEqual({ factsVersion: 1, ...none });
    expect(await readDecisionGroups(db, randomUUIDv7())).toEqual({ factsVersion: 0, ...none });
  });
});

describe('the decisions of a group', () => {
  const untranslated = (language: string) => ({ language, translated: 0, byHuman: 0 });
  const BOTH = [untranslated(LANGUAGE), untranslated(OTHER_LANGUAGE)];
  const unsaid = { gender: null, isRole: false, name: null };

  test('about genders tell the cards, those with the most lines first', async () => {
    const { projectId, aki, haru } = await checkedProject();
    const common = { id: expect.any(String), question: 'character_gender', language: null };
    const ofHaru = { ...unsaid, id: haru.id, sourceName: 'ハル' };
    const ofAki = { ...unsaid, id: aki.id, sourceName: 'アキ' };
    expect(await readDecisionRows(db, windowOf(projectId))).toEqual({
      rows: [
        { ...common, lines: 3, languages: BOTH, character: ofHaru },
        { ...common, lines: 1, languages: BOTH, character: { ...ofAki, name: '아키' } },
      ],
      total: 2,
    });
    const inOther = await readDecisionRows(
      db,
      windowOf(projectId, { viewLanguage: OTHER_LANGUAGE }),
    );
    expect(inOther.rows.map(({ character }) => character)).toEqual([ofHaru, ofAki]);
  });

  test('about names are those of the language', async () => {
    const { projectId, haru } = await checkedProject();
    const ofNames = { question: 'character_name', language: LANGUAGE } as const;
    const row = {
      id: expect.any(String),
      ...ofNames,
      lines: 3,
      languages: [untranslated(LANGUAGE)],
      character: { ...unsaid, id: haru.id, sourceName: 'ハル' },
    };
    const read = await readDecisionRows(db, windowOf(projectId, ofNames));
    expect(read).toEqual({ rows: [row], total: 1 });
  });

  test('about speakers without a card tell the speaker', async () => {
    const { projectId } = await checkedProject();
    const window = windowOf(projectId, { question: 'speaker_card' });
    const { rows, total } = await readDecisionRows(db, window);
    expect(rows).toEqual([
      {
        id: expect.any(String),
        question: 'speaker_card',
        language: null,
        lines: 1,
        languages: BOTH,
        speaker: { id: expect.any(String), designation: GUEST },
      },
    ]);
    expect(total).toBe(1);
  });

  test('are read by the window, and the total is of all', async () => {
    const { projectId } = await checkedProject();
    const linesIn = async (from: number, to: number) => {
      const { rows, total } = await readDecisionRows(db, windowOf(projectId, { from, to }));
      return { lines: rows.map(({ lines }) => lines), total };
    };
    expect(await linesIn(0, 1)).toEqual({ lines: [3], total: 2 });
    expect(await linesIn(1, 2)).toEqual({ lines: [1], total: 2 });
    expect(await linesIn(2, 3)).toEqual({ lines: [], total: 2 });
  });

  test('about as many lines stand in one order, whatever the window', async () => {
    const lines = ['アキ', 'ハル', 'ナツ', 'フユ'].map((speaker) => ({ speaker }));
    const { id: projectId } = await buildTestProject(db, database, { scenes: [lines] });
    const characters = lines.map(({ speaker }) => newCharacter({ sourceName: speaker }));
    const facts = newFacts(projectId, { characters });
    await db.transaction((transaction) => createFactsIn(transaction, facts));
    await checkFacts(db, projectId);
    const stored = await storedDecisions(db, projectId);
    const ofGender = stored.filter(({ question }) => question === 'character_gender');
    const read: string[] = [];
    for (const from of [0, 1, 2, 3]) {
      const { rows } = await readDecisionRows(db, windowOf(projectId, { from, to: from + 1 }));
      read.push(...rows.map(({ id }) => id));
    }
    expect(read).toHaveLength(4);
    expect(read).toEqual(ofGender.map(({ id }) => id));
  });

  test('are neither settled nor kept', async () => {
    const asked = await askedProject(database);
    const { projectId, cardChange } = asked;
    await keepTerm(database, asked);
    await checkFacts(db, projectId);
    await changeFact(db, cardChange({ gender: 'female' }));
    const ofTerms = { question: 'term_translations', language: LANGUAGE } as const;
    for (const window of [windowOf(projectId), windowOf(projectId, ofTerms)]) {
      expect(await readDecisionRows(db, window)).toEqual({ rows: [], total: 0 });
    }
  });

  test('are of the window asked for, though the caller changes it meanwhile', async () => {
    const { projectId, haru } = await checkedProject();
    const window = windowOf(projectId, { to: 1 });
    const reading = readDecisionRows(db, window);
    Object.assign(window, windowOf(randomUUIDv7(), { question: 'speaker_card', from: 5 }));
    const { rows, total } = await reading;
    expect(rows.map(({ character }) => character?.id)).toEqual([haru.id]);
    expect(total).toBe(2);
  });
});
