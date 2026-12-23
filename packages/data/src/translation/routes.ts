import {
  PROJECT_NOT_FOUND,
  SCENE_NOT_FOUND,
  SCENE_TRANSLATION_CANCEL_PATH,
  SCENE_TRANSLATION_PATH,
  sceneParams,
  TRANSLATE_SCENE_KIND,
  TRANSLATION_IN_PROGRESS,
  translateInput,
} from '@mythori/shared/contract/projects-api.ts';
import type {
  SceneJob,
  SceneTranslationAnswer,
  TranslateAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import { readScene } from '../lines/index.ts';
import { readProject } from '../projects/index.ts';
import type { JobKey, StandingJob } from '../queue/index.ts';
import { progressOf } from './tools/scene-progress.ts';
import type { TranslationAccess } from './types/scene-job.ts';

const LANGUAGE_MESSAGE = 'The project is not translated into this language.';

/** The scene the path names, or the one the database keeps. */
interface AskedScene {
  projectId: string;
  sceneId: string;
}

function projectNotFound() {
  return status(404, { error: { code: PROJECT_NOT_FOUND } });
}

function sceneNotFound() {
  return status(404, { error: { code: SCENE_NOT_FOUND } });
}

/**
 * What names the one job of the scene, whatever language it translates into. The ids are given as
 * the database spells them: a job is found by the text of its scope, and a path may spell an id in
 * capitals.
 */
function jobKeyOf({ workspaceId }: TranslationAccess, { projectId, sceneId }: AskedScene): JobKey {
  return { workspaceId, projectId, kind: TRANSLATE_SCENE_KIND, scope: sceneId };
}

function sceneJobOf({ closedReason, checkpoint, ...job }: StandingJob): SceneJob {
  return { ...job, reason: closedReason, progress: progressOf(checkpoint) };
}

/** Puts the scene's job into the queue and starts the run that takes it. */
async function answerTranslate(access: TranslationAccess, asked: AskedScene, language: string) {
  const { db, queue, control, workspaceId, userId } = access;
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const scene = await readScene(db, project.id, asked.sceneId);
  if (scene === null) {
    return sceneNotFound();
  }
  if (!project.targetLanguages.includes(language)) {
    const issue = { path: 'language', message: LANGUAGE_MESSAGE };
    return status(422, invalidRequestBody('body', [issue]));
  }
  const key = jobKeyOf(access, { projectId: project.id, sceneId: scene.id });
  const job = { ...key, basis: { language } };
  const end = await queue.requeueUnlessActive(job);
  if (end.kind === 'active') {
    return status(409, { error: { code: TRANSLATION_IN_PROGRESS } });
  }
  // A run that is there already is left as it stands: a paused one takes no job until the human
  // lets it go on, and the answer says so.
  const run = await control.start({ workspaceId, startedBy: userId });
  const answer: TranslateAnswer = { jobId: end.id, runState: run.state };
  return answer;
}

async function answerJob(access: TranslationAccess, asked: AskedScene) {
  const { db, queue, workspaceId } = access;
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const scene = await readScene(db, project.id, asked.sceneId);
  if (scene === null) {
    return sceneNotFound();
  }
  const job = await queue.standing(jobKeyOf(access, { projectId: project.id, sceneId: scene.id }));
  const answer: SceneTranslationAnswer = { job: job === null ? null : sceneJobOf(job) };
  return answer;
}

/**
 * Cancels the scene's job and answers it as it stands after that. The queue leaves a job that is
 * over as it ended, one that ended just before the cancel too.
 */
async function answerCancel(access: TranslationAccess, asked: AskedScene) {
  const { db, queue, workspaceId } = access;
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const scene = await readScene(db, project.id, asked.sceneId);
  if (scene === null) {
    return sceneNotFound();
  }
  const job = await queue.standing(jobKeyOf(access, { projectId: project.id, sceneId: scene.id }));
  if (job !== null) {
    await queue.cancel(job.id);
  }
  return answerJob(access, asked);
}

/**
 * The translation of a scene by the program, in a project of the workspace the access names. No
 * route declares the schema of its answer: an answer that failed one would come back as a rejected
 * request.
 */
export function translationRoutes(access: (request: Request) => TranslationAccess) {
  return new Elysia()
    .post(
      SCENE_TRANSLATION_PATH,
      ({ request, params, body }) => answerTranslate(access(request), params, body.language),
      { params: sceneParams, body: translateInput },
    )
    .get(SCENE_TRANSLATION_PATH, ({ request, params }) => answerJob(access(request), params), {
      params: sceneParams,
    })
    .post(
      SCENE_TRANSLATION_CANCEL_PATH,
      ({ request, params }) => answerCancel(access(request), params),
      { params: sceneParams },
    );
}
