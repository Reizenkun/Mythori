import {
  linesQuery,
  PROJECT_NOT_FOUND,
  projectParams,
  SCENE_LINES_PATH,
  SCENE_NOT_FOUND,
  SCENES_PATH,
  sceneParams,
  scenesQuery,
} from '@mythori/shared/contract/projects-api.ts';
import type { LinesAnswer, ScenesAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import type { ProjectsAccess, ProjectView } from '../projects/index.ts';
import { projectAnswer, readProject } from '../projects/index.ts';
import { listScenes, readScene, readSceneLines } from './store/read.ts';
import { lineViewOf } from './tools/line-view.ts';

const LANGUAGE_NOT_IN_PROJECT_MESSAGE = 'The project is not translated into this language.';

/** The project the request names, and the language it asks for. */
interface Asked {
  projectId: string;
  /** The project's first when left out. */
  language?: string | undefined;
}

interface AskedLines extends Asked {
  sceneId: string;
  from: number;
  to: number;
}

function projectNotFound() {
  return status(404, { error: { code: PROJECT_NOT_FOUND } });
}

function languageNotInProject() {
  const issue = { path: 'language', message: LANGUAGE_NOT_IN_PROJECT_MESSAGE };
  return status(422, invalidRequestBody('query', [issue]));
}

/** The language asked for, or the project's first; null when the project is not translated into it. */
function languageOf({ targetLanguages }: ProjectView, asked: string | undefined): string | null {
  const language = asked ?? targetLanguages[0];
  if (language === undefined || !targetLanguages.includes(language)) {
    return null;
  }
  return language;
}

async function answerScenes(access: ProjectsAccess, asked: Asked) {
  const { db, workspaceId } = access;
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const language = languageOf(project, asked.language);
  if (language === null) {
    return languageNotInProject();
  }
  const scenes = await listScenes(db, project.id, language);
  const answer: ScenesAnswer = { project: projectAnswer(project), language, scenes };
  return answer;
}

async function answerLines(access: ProjectsAccess, asked: AskedLines) {
  const { db, workspaceId } = access;
  const { sceneId, from, to } = asked;
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const language = languageOf(project, asked.language);
  if (language === null) {
    return languageNotInProject();
  }
  const scene = await readScene(db, project.id, sceneId);
  if (scene === null) {
    return status(404, { error: { code: SCENE_NOT_FOUND } });
  }
  const lines = await readSceneLines(db, { projectId: project.id, sceneId, language, from, to });
  const answer: LinesAnswer = { scene, language, lines: lines.map(lineViewOf) };
  return answer;
}

/**
 * The scenes and the lines of a project of the workspace the access names. No route declares the
 * schema of its answer: an answer that failed one would come back as a rejected request.
 */
export function linesRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia()
    .get(
      SCENES_PATH,
      ({ request, params, query }) => answerScenes(access(request), { ...params, ...query }),
      { params: projectParams, query: scenesQuery },
    )
    .get(
      SCENE_LINES_PATH,
      ({ request, params, query }) => answerLines(access(request), { ...params, ...query }),
      { params: sceneParams, query: linesQuery },
    );
}
