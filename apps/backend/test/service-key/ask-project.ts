import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  PROJECTS_PATH,
  SCENE_LINES_PATH,
  SCENES_PATH,
} from '@mythori/shared/contract/projects-api.ts';
import { openDataOf } from './real-program.ts';
import type { RealProgram } from './types/real-program.ts';
import type { Ask } from './types/requests.ts';

/** Makes a small project in the program's database and asks every route that shows it. */
export async function askProject(ask: Ask, program: RealProgram): Promise<void> {
  const { db, account } = openDataOf(program);
  const versions = [{ text: 'translated' }];
  const { id: projectId, scenes } = await buildTestProject(db, account, {
    scenes: [[{ speaker: 'speaker', versions }]],
  });
  const sceneId = scenes[0]?.id ?? '';
  await ask(200, 'GET', PROJECTS_PATH);
  await ask(200, 'GET', SCENES_PATH, { params: { projectId } });
  const params = { projectId, sceneId };
  await ask(200, 'GET', SCENE_LINES_PATH, { params, query: '?from=0&to=1' });
}
