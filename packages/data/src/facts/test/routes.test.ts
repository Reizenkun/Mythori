import { randomUUIDv7 } from 'node:crypto';
import {
  FACT_NOT_FOUND,
  FACTS_BUSY,
  factEditAnswer,
  factsAnswer,
} from '@mythori/shared/contract/facts-api.ts';
import { PROJECT_NOT_FOUND, PROJECTS_PATH } from '@mythori/shared/contract/projects-api.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { projects, speakers, workspaces } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../test-database/index.ts';
import { factsRoutes } from '../routes.ts';
import { createFactsIn } from '../store/create.ts';
import type { NewFacts } from '../types/facts.ts';
import { factRows } from './fact-rows.ts';
import { projectWithFacts } from './human-changes.ts';
import { fullFacts, LANGUAGE, newProject, OTHER_LANGUAGE } from './new-facts.ts';

interface Answer {
  status: number;
  body: unknown;
}

let database: TestDatabase;
let app: AnyElysia;

beforeAll(async () => {
  database = await openTestDatabase();
  const { db, workspaceId, userId } = database;
  app = new Elysia()
    .use(invalidRequestAnswer())
    .use(factsRoutes(() => ({ db, workspaceId, userId })));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function get(projectId: string, query = ''): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts${query}`;
  const response = await app.handle(new Request(url));
  return { status: response.status, body: await response.json() };
}

/** Sends an edit of a fact, by the path after that of the project's facts. */
async function put(projectId: string, fact: string, edit: unknown): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/${fact}`;
  const headers = { 'content-type': 'application/json' };
  const response = await app.handle(
    new Request(url, { method: 'PUT', headers, body: JSON.stringify(edit) }),
  );
  return { status: response.status, body: await response.json() };
}

function refusedAt(on: 'query' | 'body', path: string): Answer {
  const issues = [{ path, message: expect.any(String) }];
  return { status: 422, body: { error: { code: 'request.invalid', on, issues } } };
}

/** A project of the test's own with a card, a term and a form of address of each voice. */
async function givenFacts(): Promise<NewFacts> {
  const { db } = database;
  const given = fullFacts(await newProject(database));
  const outcome = await db.transaction((transaction) => createFactsIn(transaction, given));
  expect(outcome).toMatchObject({ kind: 'created' });
  return given;
}

describe('GET the facts of a project', () => {
  test('answers with the project and every fact in the language asked for', async () => {
    const given = await givenFacts();
    const { projectId, characters, terms, addresses } = given;
    const designation = characters[0]?.sourceName ?? '';
    await database.db.insert(speakers).values({ id: randomUUIDv7(), projectId, designation });

    const answer = await get(projectId, `?language=${LANGUAGE}`);

    expect(answer).toMatchObject({
      status: 200,
      body: {
        // Added in one write, the languages stand in the order of their tags.
        project: { id: projectId, targetLanguages: [OTHER_LANGUAGE, LANGUAGE] },
        language: LANGUAGE,
        version: 1,
        characters: [{ id: characters[0]?.id, isSpeaker: true, name: '등대지기' }],
        terms: [{ id: terms[0]?.id, target: '항구' }],
        addresses: [
          {
            id: addresses[0]?.id,
            voice: { speakerId: characters[0]?.id, sourceName: designation },
            form: '자네',
            humanFields: ['form'],
          },
          { id: addresses[1]?.id, voice: { lineKind: 'narration' }, form: '당신' },
        ],
      },
    });
    // The page reads the answer by this schema: nothing it needs is missing, nothing is dropped.
    expect(factsAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test("speaks the project's first language when none is asked for", async () => {
    const { projectId } = await givenFacts();

    expect(await get(projectId)).toMatchObject({
      status: 200,
      body: {
        language: OTHER_LANGUAGE,
        characters: [{ gender: 'male', name: null }],
        terms: [{ termKind: 'place', target: null }],
        addresses: [{ form: null }, { form: null }],
      },
    });
  });

  test('takes a language of the project in any spelling, and refuses another', async () => {
    const projectId = await newProject(database);

    expect(await get(projectId, `?language=${LANGUAGE.toUpperCase()}`)).toMatchObject({
      status: 200,
      body: { language: LANGUAGE },
    });
    expect(await get(projectId, '?language=ru')).toEqual(refusedAt('query', 'language'));
  });

  test('answers with none for a project that has never had a fact', async () => {
    const projectId = await newProject(database);

    expect(await get(projectId)).toMatchObject({
      status: 200,
      body: { version: 0, characters: [], terms: [], addresses: [] },
    });
  });

  test("finds neither another workspace's project nor one that is not there", async () => {
    const { db, userId } = database;
    const workspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: userId });
    const foreign = await newProject({ db, userId, workspaceId });

    for (const projectId of [foreign, randomUUIDv7()]) {
      expect(await get(projectId)).toEqual({
        status: 404,
        body: { error: { code: PROJECT_NOT_FOUND } },
      });
    }
  });
});

describe('PUT an edit of a fact', () => {
  /** A fact of each kind, with an edit of it, and how the answer of the facts then shows it. */
  const EDITS = [
    {
      name: 'a character',
      list: 'characters',
      id: 'cardId',
      set: { name: '관리인', gender: 'not_shown' },
      marks: ['gender', 'name'],
    },
    {
      name: 'a character that is no one person',
      list: 'characters',
      id: 'cardId',
      set: { isRole: true, gender: null },
      marks: ['isRole', 'gender'],
    },
    { name: 'a term', list: 'terms', id: 'termId', set: { target: '부두' }, marks: ['target'] },
    {
      name: 'a form of address',
      list: 'addresses',
      id: 'addressId',
      set: { form: null },
      marks: ['form'],
    },
  ] as const;

  test.each(EDITS)("changes $name as the user's, and answers with the version", async (row) => {
    const { list, set, marks } = row;
    const { db, userId } = database;
    const project = await projectWithFacts(database);
    const { projectId } = project;
    const id = project[row.id];

    const answer = await put(projectId, `${list}/${id}`, { language: LANGUAGE, set });

    expect(answer).toEqual({ status: 200, body: { version: 2 } });
    expect(factEditAnswer.parse(answer.body)).toEqual(answer.body);
    const { body } = await get(projectId, `?language=${LANGUAGE}`);
    const facts = factsAnswer.parse(body);
    const shown = facts[list].find((fact) => fact.id === id);
    expect(shown).toMatchObject({ ...set, humanFields: expect.arrayContaining([...marks]) });
    expect(facts.version).toBe(2);
    const { changes } = await factRows(db, projectId);
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      expect(change).toMatchObject({
        factId: id,
        reason: 'edit',
        changedBy: 'human',
        authorId: userId,
      });
    }
  });

  test("that names a value already a human's changes nothing, and gives no version", async () => {
    const { projectId, cardId } = await projectWithFacts(database);
    const before = await factRows(database.db, projectId);

    const answer = await put(projectId, `characters/${cardId}`, {
      language: LANGUAGE,
      set: { name: '등대지기' },
    });

    expect(answer).toEqual({ status: 200, body: { version: null } });
    expect(await factRows(database.db, projectId)).toEqual(before);
  });

  test("that names the value a model gave makes it the user's, and gives a version", async () => {
    const { projectId, termId } = await projectWithFacts(database);

    const answer = await put(projectId, `terms/${termId}`, {
      language: LANGUAGE,
      set: { target: '항구' },
    });

    expect(answer).toEqual({ status: 200, body: { version: 2 } });
    const { body } = await get(projectId, `?language=${LANGUAGE}`);
    const term = factsAnswer.parse(body).terms.find(({ id }) => id === termId);
    expect(term?.target).toBe('항구');
    expect(term?.humanFields.toSorted()).toEqual(['forbidden', 'target']);
  });

  test('finds no fact that is not there, is of another kind or of another project', async () => {
    const { projectId, cardId } = await projectWithFacts(database);
    const other = await projectWithFacts(database);
    const edit = { language: LANGUAGE, set: { target: '부두' } };

    for (const id of [randomUUIDv7(), cardId, other.termId]) {
      expect(await put(projectId, `terms/${id}`, edit)).toEqual({
        status: 404,
        body: { error: { code: FACT_NOT_FOUND } },
      });
    }
    expect(await put(randomUUIDv7(), `terms/${other.termId}`, edit)).toEqual({
      status: 404,
      body: { error: { code: PROJECT_NOT_FOUND } },
    });
  });

  test('refuses a value the program does not keep, at its field', async () => {
    const { projectId, cardId, termId, addressId } = await projectWithFacts(database);
    const before = await factRows(database.db, projectId);
    const refused: [string, object, string][] = [
      [`characters/${cardId}`, { name: '관리인', manner: ' ' }, 'set.manner'],
      [`characters/${cardId}`, { gender: 'unknown' }, 'set.gender'],
      // The card keeps its gender, which a role has not.
      [`characters/${cardId}`, { isRole: true }, 'set'],
      [`terms/${termId}`, { note: '\u0000' }, 'set.note'],
      [`addresses/${addressId}`, { form: '' }, 'set.form'],
      [`terms/${termId}`, {}, 'set'],
    ];

    for (const [fact, set, path] of refused) {
      const answer = await put(projectId, fact, { language: LANGUAGE, set });
      expect(answer, path).toEqual(refusedAt('body', path));
    }
    const inOther = { language: 'ru', set: { target: '부두' } };
    expect(await put(projectId, `terms/${termId}`, inOther)).toEqual(refusedAt('body', 'language'));
    expect(await factRows(database.db, projectId)).toEqual(before);
  });

  // The hold outlasts the edit's own limit, which therefore ends the wait.
  test('is told that the facts are busy while another write holds them', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const { projectId, termId } = await projectWithFacts(database);
    const held = heldLock(database.db, async (transaction) => {
      const isTheProject = eq(projects.id, projectId);
      await transaction.select().from(projects).where(isTheProject).for('no key update');
    });
    try {
      await held.locked;
      const edit = { language: LANGUAGE, set: { target: '부두' } };
      expect(await put(projectId, `terms/${termId}`, edit)).toEqual({
        status: 409,
        body: { error: { code: FACTS_BUSY } },
      });
    } finally {
      held.release();
      await held.done;
    }
  });
});
