import { randomUUIDv7 } from 'node:crypto';
import { createFactsIn } from '@mythori/data/facts/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  DECISION_ROWS_PATH,
  DECISIONS_PATH,
  FACTS_CHECK_PATH,
} from '@mythori/shared/contract/decisions-api.ts';
import {
  ADDRESS_PATH,
  CHARACTER_PATH,
  FACT_CHANGE_LINES_PATH,
  FACT_CHANGE_PATH,
  FACT_CHANGES_PATH,
  FACTS_PATH,
  NARRATOR_PATH,
  TERM_PATH,
} from '@mythori/shared/contract/facts-api.ts';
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
 * Makes a small project with facts in the program's database, asks every route that shows it, edits
 * each of its facts and one of its two lines. The other has no translation.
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
  await askFacts(ask, program, { projectId, language });
  const params = { projectId, sceneId };
  await askNarratorAndDecisions(ask, params);
  await ask(200, 'GET', SCENE_LINES_PATH, { params, query: '?from=0&to=2' });
  await ask(200, 'PUT', LINE_TRANSLATION_PATH, {
    params: { projectId, lineId: scene?.lineIds[0] ?? '' },
    body: JSON.stringify({ language, text: 'edited', expectedSeq: 1, sourceRevision: 1 }),
  });
  return { projectId, sceneId, language };
}

/** Makes a fact of each kind in the project, asks for them all, edits each and asks for the changes. */
async function askFacts(
  ask: Ask,
  program: RealProgram,
  { projectId, language }: Pick<AskedProject, 'projectId' | 'language'>,
): Promise<void> {
  const [cardId, termId, addressId] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
  const said = { note: null, humanFields: [] };
  const card = { ...said, id: cardId, sourceName: 'speaker', aliases: [], gender: null };
  const facts = {
    projectId,
    language,
    characters: [{ ...card, description: null, name: null, manner: null }],
    terms: [{ ...said, id: termId, source: 'term', termKind: null, target: null, forbidden: [] }],
    addresses: [
      { id: addressId, voice: { speakerId: cardId }, form: 'form', quote: null, humanFields: [] },
    ],
  };
  const { db } = openDataOf(program);
  const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
  if (made.kind === 'refused') {
    throw new Error(`the facts of the journey were refused: ${made.reason}`);
  }
  await ask(200, 'GET', FACTS_PATH, { params: { projectId } });
  const edits = [
    { path: CHARACTER_PATH, factId: cardId, set: { name: 'edited' } },
    { path: TERM_PATH, factId: termId, set: { target: 'edited' } },
    { path: ADDRESS_PATH, factId: addressId, set: { form: 'edited' } },
  ];
  for (const { path, factId, set } of edits) {
    const body = JSON.stringify({ language, set });
    await ask(200, 'PUT', path, { params: { projectId, factId }, body });
  }
  await ask(200, 'GET', FACT_CHANGES_PATH, { params: { projectId } });
  // The facts were made as version 1: the first edit is the version after it.
  const params = { projectId, version: '2' };
  await ask(200, 'GET', FACT_CHANGE_PATH, { params });
  await ask(200, 'GET', FACT_CHANGE_LINES_PATH, { params, query: '?from=0&to=2' });
}

/**
 * Says who narrates the scene, then checks the facts and asks for the decisions that opened. The
 * check is over when it answers. It opens one about the project's character, who has no gender.
 */
async function askNarratorAndDecisions(
  ask: Ask,
  { projectId, sceneId }: Pick<AskedProject, 'projectId' | 'sceneId'>,
): Promise<void> {
  const params = { projectId, sceneId };
  const body = JSON.stringify({ set: { person: 'third' } });
  await ask(200, 'PUT', NARRATOR_PATH, { params, body });
  await ask(200, 'GET', NARRATOR_PATH, { params });
  await ask(200, 'POST', FACTS_CHECK_PATH, { params: { projectId } });
  await ask(200, 'GET', DECISIONS_PATH, { params: { projectId } });
  const query = '?question=character_gender&from=0&to=2';
  await ask(200, 'GET', DECISION_ROWS_PATH, { params: { projectId }, query });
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
