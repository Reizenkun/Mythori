import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  LINE_TRANSLATION_PATH,
  PROJECTS_PATH,
  SCENE_LINES_PATH,
  SCENE_TRANSLATION_CANCEL_PATH,
  SCENE_TRANSLATION_PATH,
  SCENES_PATH,
  sceneTranslationAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import { UNANSWERED_WORDS } from './calling-job.ts';
import { openDataOf } from './real-program.ts';
import { JOB_END_LIMIT_MS } from './run-journey.ts';
import { jsonOf } from './scans.ts';
import type { EchoService } from './types/echo-service.ts';
import type { AskedProject, SceneTraces } from './types/project-journey.ts';
import type { RealProgram } from './types/real-program.ts';
import type { Ask } from './types/requests.ts';

/**
 * Makes a small project in the program's database, asks every route that shows it and edits one of
 * its two lines. The other has no translation.
 */
export async function askProject(ask: Ask, program: RealProgram): Promise<AskedProject> {
  const { db, account } = openDataOf(program);
  const versions = [{ text: 'translated' }];
  const project = await buildTestProject(db, account, {
    scenes: [[{ speaker: 'speaker', versions }, {}]],
  });
  const { id: projectId, language } = project;
  const [scene] = project.scenes;
  const sceneId = scene?.id ?? '';
  await ask(200, 'GET', PROJECTS_PATH);
  await ask(200, 'GET', SCENES_PATH, { params: { projectId } });
  const params = { projectId, sceneId };
  await ask(200, 'GET', SCENE_LINES_PATH, { params, query: '?from=0&to=2' });
  await ask(200, 'PUT', LINE_TRANSLATION_PATH, {
    params: { projectId, lineId: scene?.lineIds[0] ?? '' },
    body: JSON.stringify({ language, text: 'edited', expectedSeq: 1, sourceRevision: 1 }),
  });
  return { projectId, sceneId, language };
}

/** Whom the translation is asked of, and through what. */
interface Parts {
  ask: Ask;
  echo: EchoService;
  project: AskedProject;
  /** The echo service as the program knows it, with the model it lists. */
  choice: { serviceId: string; modelId: string };
  /** The last stored event before the request: the report read is of the run it starts. */
  lastEventId: number;
}

/**
 * Asks for the translation of the project's scene and waits for the end of its run. The echo
 * service refuses the call as a model that will not answer, so the job counts the one line it asked
 * for as refused. The job is over by then, and the cancel asked for after it leaves it as it is.
 */
export async function askTranslation(parts: Parts): Promise<SceneTraces> {
  const { ask, echo, project, choice, lastEventId } = parts;
  const { language, ...params } = project;
  const before = echo.requests.length;
  echo.mode = { kind: 'fail', status: 400, words: UNANSWERED_WORDS };
  await ask(200, 'PUT', '/api/model-choices/:field', {
    params: { field: 'junior' },
    body: JSON.stringify({ ...choice, params: {} }),
  });
  await ask(200, 'POST', SCENE_TRANSLATION_PATH, { params, body: JSON.stringify({ language }) });
  await ask(200, 'GET', '/api/events', {
    stream: true,
    until: 'event: run.report',
    lastEventId: String(lastEventId),
    limitMs: JOB_END_LIMIT_MS,
  });
  const { body, route } = await ask(200, 'GET', SCENE_TRANSLATION_PATH, { params });
  const { job } = sceneTranslationAnswer.parse(jsonOf(body, route));
  await ask(200, 'POST', SCENE_TRANSLATION_CANCEL_PATH, { params });
  return { job, requests: echo.requests.slice(before) };
}
