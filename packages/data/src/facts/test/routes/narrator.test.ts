import { randomUUIDv7 } from 'node:crypto';
import { FACTS_NONE, narratorAnswer } from '@mythori/shared/contract/facts-api.ts';
import {
  PROJECT_NOT_FOUND,
  PROJECTS_PATH,
  SCENE_NOT_FOUND,
} from '@mythori/shared/contract/projects-api.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { invalidRequestAnswer } from '../../../invalid-request/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { factsRoutes } from '../../routes.ts';
import { readNarrator } from '../../store/read.ts';
import { askedProject } from '../projects/asked-project.ts';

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

async function ask(projectId: string, sceneId: string, request?: RequestInit): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/narrators/${sceneId}`;
  const response = await app.handle(new Request(url, request));
  return { status: response.status, body: await response.json() };
}

/** Sends a human's word about who narrates the scene. */
function put(projectId: string, sceneId: string, edit: unknown): Promise<Answer> {
  const headers = { 'content-type': 'application/json' };
  return ask(projectId, sceneId, { method: 'PUT', headers, body: JSON.stringify(edit) });
}

const notFound = (code: string): Answer => ({ status: 404, body: { error: { code } } });

describe('GET who narrates a scene', () => {
  const MARKS = ['person', 'characterId'];
  type Asked = Awaited<ReturnType<typeof askedProject>>;

  test.each<{ name: string; set?: (asked: Asked) => object; told: (asked: Asked) => unknown }>([
    { name: 'nobody has said anything of', told: () => null },
    {
      name: 'a character narrates, with his name',
      set: ({ cardId }) => ({ person: 'first', characterId: cardId }),
      told: ({ cardId: id }) => {
        return { person: 'first', character: { id, sourceName: 'ミナ' }, humanFields: MARKS };
      },
    },
    {
      name: 'none of the characters narrates',
      set: () => ({ person: 'first', characterId: null }),
      told: () => ({ person: 'first', character: null, humanFields: MARKS }),
    },
    {
      name: 'somebody nobody has named narrates',
      set: () => ({ person: 'first' }),
      told: () => ({ person: 'first', character: null, humanFields: ['person'] }),
    },
    {
      name: 'a human left open',
      set: () => ({ person: null }),
      told: () => ({ person: null, character: null, humanFields: ['person'] }),
    },
  ])('answers for a scene that $name', async ({ set, told }) => {
    const asked = await askedProject(database);
    const { projectId, sceneId } = asked;
    if (set !== undefined) {
      expect(await put(projectId, sceneId, { set: set(asked) })).toMatchObject({ status: 200 });
    }

    const answer = await ask(projectId, sceneId);

    expect(answer).toEqual({ status: 200, body: { narrator: told(asked) } });
    // The page reads the answer by this schema: nothing it needs is missing, nothing is dropped.
    expect(narratorAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test('finds no scene that is not there, or is of another project', async () => {
    const [{ projectId }, other] = [await askedProject(database), await askedProject(database)];
    await put(other.projectId, other.sceneId, { set: { person: 'third' } });
    for (const sceneId of [randomUUIDv7(), other.sceneId]) {
      expect(await ask(projectId, sceneId)).toEqual(notFound(SCENE_NOT_FOUND));
    }
    expect(await ask(randomUUIDv7(), other.sceneId)).toEqual(notFound(PROJECT_NOT_FOUND));
  });
});

describe('PUT who narrates a scene', () => {
  test("is the user's word, and answers with the version and the lines", async () => {
    const { projectId, cardId, sceneId } = await askedProject(database);
    const set = { person: 'first', characterId: cardId };

    const answer = await put(projectId, sceneId, { set });

    expect(answer).toEqual({ status: 200, body: { version: 2, lines: 0 } });
    expect(await readNarrator(database.db, projectId, sceneId)).toEqual({
      person: 'first',
      character: { id: cardId, sourceName: 'ミナ' },
      humanFields: ['person', 'characterId'],
    });
  });

  test('is refused for a scene that is not there, or is of another project', async () => {
    const [{ projectId }, other] = [await askedProject(database), await askedProject(database)];
    const edit = { set: { person: 'third' } };
    for (const sceneId of [randomUUIDv7(), other.sceneId]) {
      const answer = await put(projectId, sceneId, edit);
      expect(answer).toEqual(notFound(SCENE_NOT_FOUND));
    }
    const answer = await put(randomUUIDv7(), other.sceneId, edit);
    expect(answer).toEqual(notFound(PROJECT_NOT_FOUND));
  });

  test('is refused when it says nothing, or what cannot be', async () => {
    const { projectId, cardId, sceneId } = await askedProject(database);
    for (const [set, path] of [
      [{}, 'set'],
      [{ person: 'fourth' }, 'set.person'],
      [{ person: 'third', characterId: cardId }, 'set'],
    ] as const) {
      const answer = await put(projectId, sceneId, { set });
      const issues = [{ path, message: expect.any(String) }];
      const error = { code: 'request.invalid', on: 'body', issues };
      expect(answer).toEqual({ status: 422, body: { error } });
    }
    expect(await readNarrator(database.db, projectId, sceneId)).toBeNull();
  });

  test('is refused for a project that has never had a fact', async () => {
    const { id, scenes } = await buildTestProject(database.db, database, { scenes: [[{}]] });
    const edit = { set: { person: 'third' } };
    const answer = await put(id, scenes[0]?.id ?? '', edit);
    expect(answer).toEqual({ status: 409, body: { error: { code: FACTS_NONE } } });
  });
});
