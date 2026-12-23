import { randomUUIDv7 } from 'node:crypto';
import { PROJECTS_PATH, projectsAnswer } from '@mythori/shared/contract/projects-api.ts';
import { Elysia } from 'elysia';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { workspaces } from '../../database/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { projectsRoutes } from '../routes.ts';
import { createProject } from '../store/projects.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A workspace of the test's own, in which it finds only the projects it made. */
async function newWorkspace(): Promise<string> {
  const id = randomUUIDv7();
  await database.db.insert(workspaces).values({ id, name: '', ownerId: database.userId });
  return id;
}

async function newProject(workspaceId: string, name: string, targetLanguages: string[]) {
  const outcome = await createProject(database.db, {
    workspaceId,
    createdBy: database.userId,
    name,
    kind: 'developer_files',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    targetLanguages,
  });
  if (outcome.kind === 'refused') {
    throw new Error(`the project was refused: ${outcome.reason}`);
  }
  return outcome.project.id;
}

async function listed(workspaceId: string): Promise<unknown> {
  const { db, userId } = database;
  const app = new Elysia().use(projectsRoutes(() => ({ db, workspaceId, userId })));
  const response = await app.handle(new Request(`http://localhost${PROJECTS_PATH}`));
  expect(response.status).toBe(200);
  return await response.json();
}

test("answers with the workspace's own projects, in the order they were made", async () => {
  const [workspaceId, otherWorkspaceId] = [await newWorkspace(), await newWorkspace()];
  const first = await newProject(workspaceId, 'first', ['ko', 'ru']);
  const second = await newProject(workspaceId, 'second', ['pt-BR']);
  await newProject(otherWorkspaceId, 'of another workspace', ['ko']);
  const answer = await listed(workspaceId);
  expect(answer).toEqual({
    projects: [
      { id: first, name: 'first', sourceLanguage: 'ja', targetLanguages: ['ko', 'ru'] },
      { id: second, name: 'second', sourceLanguage: 'ja', targetLanguages: ['pt-BR'] },
    ],
  });
  expect(projectsAnswer.parse(answer)).toEqual(answer);
});

test('answers with no project for a workspace that has none', async () => {
  expect(await listed(await newWorkspace())).toEqual({ projects: [] });
});
