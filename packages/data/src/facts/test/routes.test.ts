import { randomUUIDv7 } from 'node:crypto';
import { factsAnswer } from '@mythori/shared/contract/facts-api.ts';
import { PROJECT_NOT_FOUND, PROJECTS_PATH } from '@mythori/shared/contract/projects-api.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { speakers, workspaces } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { factsRoutes } from '../routes.ts';
import { createFactsIn } from '../store/create.ts';
import type { NewFacts } from '../types/facts.ts';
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

/** A project of the test's own with a card, a term and a form of address of each voice. */
async function projectWithFacts(): Promise<NewFacts> {
  const { db } = database;
  const given = fullFacts(await newProject(database));
  const outcome = await db.transaction((transaction) => createFactsIn(transaction, given));
  expect(outcome).toMatchObject({ kind: 'created' });
  return given;
}

describe('GET the facts of a project', () => {
  test('answers with the project and every fact in the language asked for', async () => {
    const given = await projectWithFacts();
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
    const { projectId } = await projectWithFacts();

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
    expect(await get(projectId, '?language=ru')).toEqual({
      status: 422,
      body: {
        error: {
          code: 'request.invalid',
          on: 'query',
          issues: [{ path: 'language', message: expect.any(String) }],
        },
      },
    });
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
