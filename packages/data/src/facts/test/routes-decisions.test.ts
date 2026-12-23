import { randomUUIDv7 } from 'node:crypto';
import {
  DECISIONS_WINDOW_MAX,
  decisionsAnswer,
  rowsAnswer,
} from '@mythori/shared/contract/decisions-api.ts';
import { PROJECT_NOT_FOUND, PROJECTS_PATH } from '@mythori/shared/contract/projects-api.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { projects, workspaces } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { factsRoutes } from '../routes.ts';
import { changeFact } from '../store/change.ts';
import { checkFacts } from '../store/decisions/check.ts';
import { LANGUAGE, OTHER_LANGUAGE } from './new-facts.ts';
import { askedProject } from './projects/asked-project.ts';
import { projectWithLines } from './projects/project-with-lines.ts';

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

async function get(projectId: string, rest = ''): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/decisions${rest}`;
  const response = await app.handle(new Request(url));
  return { status: response.status, body: await response.json() };
}

const NOT_FOUND = { status: 404, body: { error: { code: PROJECT_NOT_FOUND } } };

/** A project whose facts were checked: of its card a gender and two names are asked. */
async function checkedProject() {
  const asked = await askedProject(database);
  await checkFacts(database.db, asked.projectId);
  return asked;
}

describe('GET the decisions of a project', () => {
  test('answers with none and no check for facts nobody has checked', async () => {
    const { projectId } = await askedProject(database);

    const answer = await get(projectId);

    expect(answer).toMatchObject({
      status: 200,
      body: {
        project: { id: projectId, targetLanguages: [LANGUAGE, OTHER_LANGUAGE] },
        factsVersion: 1,
        checkedVersion: null,
        checkedAt: null,
        groups: [],
      },
    });
    // The page reads the answer by this schema: nothing it needs is missing, nothing is dropped.
    expect(decisionsAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test('answers with the open ones by their questions, and with what was checked', async () => {
    const { projectId, cardChange } = await checkedProject();
    const change = cardChange({ gender: 'female' });
    expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', version: 2 });

    const answer = await get(projectId);

    expect(answer).toMatchObject({
      status: 200,
      body: {
        factsVersion: 2,
        checkedVersion: 1,
        checkedAt: expect.any(String),
        groups: [
          { question: 'speaker_card', language: null, open: 1, lines: 1 },
          { question: 'scene_narrator', language: null, open: 1, lines: 1 },
          { question: 'character_name', language: OTHER_LANGUAGE, open: 1, lines: 2 },
          { question: 'character_name', language: LANGUAGE, open: 1, lines: 2 },
        ],
      },
    });
    expect(decisionsAnswer.parse(answer.body)).toEqual(answer.body);
  });
});

describe('GET the decisions of a question', () => {
  const rowsOf = async (projectId: string, query: string) => {
    const { status, body } = await get(projectId, `/rows?from=0&to=200&question=${query}`);
    expect(status).toBe(200);
    // By the schema the page reads it by, as above.
    const answer = rowsAnswer.parse(body);
    expect(answer).toEqual(body);
    return answer;
  };

  test('answers with the ones of a language, the first of the project unless one is given', async () => {
    const { projectId, cardId } = await checkedProject();
    const character = { id: cardId, sourceName: 'ミナ', gender: null, isRole: false, name: null };
    const common = { question: 'character_name', lines: 2, character };
    const untranslated = { translated: 0, byHuman: 0 };

    for (const [query, language] of [
      ['character_name', LANGUAGE],
      [`character_name&language=${OTHER_LANGUAGE.toUpperCase()}`, OTHER_LANGUAGE],
    ] as const) {
      const languages = [{ language, ...untranslated }];
      const row = { ...common, id: expect.any(String), language, languages };
      expect(await rowsOf(projectId, query)).toEqual({ rows: [row], total: 1 });
    }
  });

  test('answers with the ones about the original in any language, with its names', async () => {
    const { projectId, cardChange } = await checkedProject();
    await changeFact(database.db, cardChange({ name: '미나' }));

    for (const [query, name] of [
      ['character_gender', '미나'],
      [`character_gender&language=${OTHER_LANGUAGE}`, null],
    ] as const) {
      expect(await rowsOf(projectId, query)).toMatchObject({
        rows: [
          {
            language: null,
            languages: [{ language: LANGUAGE }, { language: OTHER_LANGUAGE }],
            character: { name },
          },
        ],
        total: 1,
      });
    }
    expect(await rowsOf(projectId, 'speaker_card')).toMatchObject({
      rows: [{ speaker: { designation: '客' } }],
      total: 1,
    });
  });

  test('answers with a title no more once a human said that no character bears it', async () => {
    const { projectId, ids, changeOf } = await projectWithLines(database);
    const asTitle = changeOf({ fact: 'term', id: ids.term, set: { termKind: 'person' } });
    await changeFact(database.db, asTitle);
    await checkFacts(database.db, projectId);
    const asked = { rows: [{ term: { id: ids.term } }], total: 1 };
    expect(await rowsOf(projectId, 'term_bearer')).toMatchObject(asked);

    const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/terms/${ids.term}`;
    const headers = { 'content-type': 'application/json' };
    const body = JSON.stringify({ language: LANGUAGE, set: { bearers: [] } });
    const response = await app.handle(new Request(url, { method: 'PUT', headers, body }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 3, lines: 0 });
    expect(await rowsOf(projectId, 'term_bearer')).toEqual({ rows: [], total: 0 });
  });

  test('answers with the window alone', async () => {
    const { projectId } = await checkedProject();
    expect(await get(projectId, '/rows?question=character_gender&from=1&to=2')).toEqual({
      status: 200,
      body: { rows: [], total: 1 },
    });
  });

  test('refuses an unknown question, a wide window, and a language the project has not', async () => {
    const { projectId } = await checkedProject();
    const refused: [query: string, path: string][] = [
      ['question=character_age&from=0&to=1', 'question'],
      [`question=character_gender&from=0&to=${DECISIONS_WINDOW_MAX + 1}`, 'to'],
      ['question=character_name&language=ru&from=0&to=1', 'language'],
      ['question=character_gender&language=ru&from=0&to=1', 'language'],
    ];
    for (const [query, path] of refused) {
      const issues = [{ path, message: expect.any(String) }];
      expect(await get(projectId, `/rows?${query}`), query).toEqual({
        status: 422,
        body: { error: { code: 'request.invalid', on: 'query', issues } },
      });
    }
  });
});

test("neither read finds another workspace's project, nor one that is not there", async () => {
  const { db, userId } = database;
  const { projectId } = await checkedProject();
  const workspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: userId });
  await db.update(projects).set({ workspaceId }).where(eq(projects.id, projectId));

  for (const id of [projectId, randomUUIDv7()]) {
    expect(await get(id)).toEqual(NOT_FOUND);
    expect(await get(id, '/rows?question=character_gender&from=0&to=1')).toEqual(NOT_FOUND);
  }
});
