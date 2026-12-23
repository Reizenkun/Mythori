import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  linesAnswer,
  PROJECTS_PATH,
  projectsAnswer,
  scenesAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { FRAME_WAIT_MS, liveBackend, SOCKET_TEST_TIMEOUT_MS } from '../live-backend.ts';

let database: TestDatabase;
let backend: Awaited<ReturnType<typeof liveBackend>>;

beforeAll(async () => {
  database = await openTestDatabase();
  backend = await liveBackend(database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await backend?.close();
  await database?.close();
}, 2 * TEST_DATABASE_TIMEOUT_MS);

async function ask(path: string): Promise<unknown> {
  const { baseUrl, headers } = backend;
  const signal = AbortSignal.timeout(FRAME_WAIT_MS);
  const answer = await fetch(`${baseUrl}${path}`, { headers, signal });
  expect(answer.status).toBe(200);
  return await answer.json();
}

test(
  'the way from the projects to the lines of a scene, over the routes of the program',
  async () => {
    const versions = [{ text: 'translated 𠮷' }];
    const built = await buildTestProject(backend.data.db, database, {
      scenes: [[{}], [{ source: '物語', versions }]],
    });
    const { projects } = projectsAnswer.parse(await ask(PROJECTS_PATH));
    expect(projects.map((project) => project.id)).toEqual([built.id]);
    const scenesPath = `${PROJECTS_PATH}/${built.id}/scenes`;
    const { scenes } = scenesAnswer.parse(await ask(scenesPath));
    expect(scenes.map((scene) => scene.id)).toEqual(built.scenes.map((scene) => scene.id));
    const { lines } = linesAnswer.parse(
      await ask(`${scenesPath}/${scenes[1]?.id}/lines?from=0&to=200`),
    );
    expect(lines).toMatchObject([
      { source: '物語', translation: { text: 'translated 𠮷', lastChangedBy: 'model' } },
    ]);
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);
