import { randomUUIDv7 } from 'node:crypto';
import {
  LINES_WINDOW_MAX,
  linesAnswer,
  PROJECT_NOT_FOUND,
  PROJECTS_PATH,
  SCENE_NOT_FOUND,
  scenesAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { workspaces } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import type { TestProject } from '../../test-project/index.ts';
import { buildTestProject } from '../../test-project/index.ts';
import { linesRoutes } from '../routes.ts';

interface Answer {
  status: number;
  body: unknown;
}

let database: TestDatabase;
let app: AnyElysia;
/** Two scenes, translated into Brazilian Portuguese; no test changes it. */
let project: TestProject;
/** The same scenes in a workspace the routes do not serve. */
let foreign: TestProject;

const SHAPE = {
  language: 'pt-BR',
  scenes: [
    [
      { speaker: 'A', versions: [{ text: 'by a model' }] },
      {
        speaker: 'A',
        speakerDisplay: 'shown name',
        versions: [{ text: 'by a model' }, { text: 'by a human', changedBy: 'human' }],
      },
      { source: 'closed', notTranslatedReason: 'key' },
    ],
    [{}],
  ],
} as const;

beforeAll(async () => {
  database = await openTestDatabase();
  const { db, workspaceId, userId } = database;
  app = new Elysia()
    .use(invalidRequestAnswer())
    .use(linesRoutes(() => ({ db, workspaceId, userId })));
  project = await buildTestProject(db, database, SHAPE);
  const otherWorkspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
  foreign = await buildTestProject(db, { userId, workspaceId: otherWorkspaceId }, SHAPE);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function get(path: string): Promise<Answer> {
  const response = await app.handle(new Request(`http://localhost${path}`));
  return { status: response.status, body: await response.json() };
}

function scenesPath(projectId: string): string {
  return `${PROJECTS_PATH}/${projectId}/scenes`;
}

/** The path of the lines of the project's scene, by its number, or of the scene of the id. */
function linesPath({ id, scenes }: TestProject, scene: number | string): string {
  const sceneId = typeof scene === 'number' ? scenes[scene]?.id : scene;
  return `${scenesPath(id)}/${sceneId}/lines`;
}

function notFound(code: string): Answer {
  return { status: 404, body: { error: { code } } };
}

function refusedAt(path: string): Answer {
  const issues = [{ path, message: expect.any(String) }];
  return { status: 422, body: { error: { code: 'request.invalid', on: 'query', issues } } };
}

describe('GET the scenes of a project', () => {
  test('answers with the project, its first language and the scenes counted in it', async () => {
    const [first, second] = project.scenes;
    const answer = await get(scenesPath(project.id));
    expect(answer).toEqual({
      status: 200,
      body: {
        project: {
          id: project.id,
          name: 'test project',
          sourceLanguage: 'ja',
          targetLanguages: ['pt-BR'],
        },
        language: 'pt-BR',
        scenes: [
          { id: first?.id, key: first?.key, title: null, lines: 3, translated: 2, notByModel: 1 },
          { id: second?.id, key: second?.key, title: null, lines: 1, translated: 0, notByModel: 0 },
        ],
      },
    });
    expect(scenesAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test('takes a language of the project in any spelling, and refuses another', async () => {
    const inIts = await get(`${scenesPath(project.id)}?language=PT-br`);
    expect(inIts).toMatchObject({ status: 200, body: { language: 'pt-BR' } });
    expect(await get(`${scenesPath(project.id)}?language=ru`)).toEqual(refusedAt('language'));
  });

  test("finds neither another workspace's project nor one that is not there", async () => {
    expect(await get(scenesPath(foreign.id))).toEqual(notFound(PROJECT_NOT_FOUND));
    expect(await get(scenesPath(randomUUIDv7()))).toEqual(notFound(PROJECT_NOT_FOUND));
  });
});

describe('GET the lines of a scene', () => {
  test('answers with the scene and the lines of the window', async () => {
    const [scene] = project.scenes;
    const [first, second, third] = scene?.lineIds ?? [];
    const answer = await get(`${linesPath(project, 0)}?from=0&to=200`);
    const line = { sourceRevision: 1, isClosed: false };
    expect(answer).toEqual({
      status: 200,
      body: {
        scene: { id: scene?.id, key: scene?.key, title: null, lines: 3 },
        language: 'pt-BR',
        lines: [
          {
            ...line,
            id: first,
            position: 0,
            kind: 'dialogue',
            speaker: 'A',
            source: 'line 1',
            translation: { text: 'by a model', seq: 1, lastChangedBy: 'model' },
          },
          {
            ...line,
            id: second,
            position: 1,
            kind: 'dialogue',
            speaker: 'shown name',
            source: 'line 2',
            translation: { text: 'by a human', seq: 2, lastChangedBy: 'human' },
          },
          {
            ...line,
            id: third,
            position: 2,
            kind: 'narration',
            speaker: null,
            source: 'closed',
            isClosed: true,
            translation: null,
          },
        ],
      },
    });
    expect(linesAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test('gives only the lines the window takes, and none past the end of the scene', async () => {
    const [, second] = project.scenes[0]?.lineIds ?? [];
    const one = await get(`${linesPath(project, 0)}?from=1&to=2`);
    expect(one).toMatchObject({ status: 200, body: { lines: [{ id: second }] } });
    const past = await get(`${linesPath(project, 0)}?from=200&to=400`);
    expect(past).toMatchObject({ status: 200, body: { scene: { lines: 3 }, lines: [] } });
  });

  test('takes the widest window, and refuses a wider one, an empty one and a language not of the project', async () => {
    const path = linesPath(project, 0);
    const widest = await get(`${path}?from=0&to=${LINES_WINDOW_MAX}`);
    expect(widest.status).toBe(200);
    expect(await get(`${path}?from=0&to=${LINES_WINDOW_MAX + 1}`)).toEqual(refusedAt('to'));
    expect(await get(`${path}?from=2&to=2`)).toEqual(refusedAt('to'));
    expect(await get(`${path}?from=0&to=200&language=ru`)).toEqual(refusedAt('language'));
  });

  test("finds neither another workspace's project, nor a scene of another project or none", async () => {
    const window = 'from=0&to=200';
    const inForeign = await get(`${linesPath(foreign, 0)}?${window}`);
    expect(inForeign).toEqual(notFound(PROJECT_NOT_FOUND));
    const foreignScene = foreign.scenes[0]?.id ?? '';
    for (const sceneId of [foreignScene, randomUUIDv7()]) {
      const answer = await get(`${linesPath(project, sceneId)}?${window}`);
      expect(answer).toEqual(notFound(SCENE_NOT_FOUND));
    }
  });
});
