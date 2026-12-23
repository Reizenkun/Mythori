import { randomUUIDv7 } from 'node:crypto';
import { FACTS_NONE } from '@mythori/shared/contract/facts-api.ts';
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

/** Sends a human's word about who narrates the scene. */
async function put(projectId: string, sceneId: string, edit: unknown): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/narrators/${sceneId}`;
  const headers = { 'content-type': 'application/json' };
  const response = await app.handle(
    new Request(url, { method: 'PUT', headers, body: JSON.stringify(edit) }),
  );
  return { status: response.status, body: await response.json() };
}

const notFound = (code: string): Answer => ({ status: 404, body: { error: { code } } });

describe('PUT who narrates a scene', () => {
  test("is the user's word, and answers with the version and the lines", async () => {
    const { projectId, cardId, sceneId } = await askedProject(database);
    const set = { person: 'first', characterId: cardId };

    const answer = await put(projectId, sceneId, { set });

    expect(answer).toEqual({ status: 200, body: { version: 2, lines: 1 } });
    const told = { ...set, humanFields: ['person', 'characterId'] };
    expect(await readNarrator(database.db, projectId, sceneId)).toEqual(told);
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
