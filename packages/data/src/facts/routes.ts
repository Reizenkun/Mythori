import {
  ADDRESS_PATH,
  addressEdit,
  CHARACTER_PATH,
  characterEdit,
  FACT_NOT_FOUND,
  FACTS_BUSY,
  FACTS_NONE,
  FACTS_PATH,
  factParams,
  factsQuery,
  TERM_PATH,
  termEdit,
} from '@mythori/shared/contract/facts-api.ts';
import { PROJECT_NOT_FOUND, projectParams } from '@mythori/shared/contract/projects-api.ts';
import type { FactEditAnswer, FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import type { ProjectsAccess } from '../projects/index.ts';
import { projectAnswer, readProject } from '../projects/index.ts';
import { changeFact } from './store/change.ts';
import { readFacts } from './store/read.ts';
import type { FactWrite } from './types/facts.ts';

const LANGUAGE_MESSAGE = 'The project is not translated into this language.';
const VALUE_MESSAGE = 'The program does not keep this value.';

/** Why the facts changed, as their history keeps it: a human edited one on its page. */
const EDIT_REASON = 'edit';

type Refusal = Extract<Awaited<ReturnType<typeof changeFact>>, { kind: 'refused' }>['reason'];

/** The project the request names, and the language it asks for. */
interface Asked {
  projectId: string;
  /** The project's first when left out. */
  language?: string | undefined;
}

/** An edit of one fact of the project the path names. */
interface AskedEdit {
  projectId: string;
  language: string;
  write: FactWrite;
}

function projectNotFound() {
  return status(404, { error: { code: PROJECT_NOT_FOUND } });
}

function invalid(on: 'query' | 'body', path: string, message: string) {
  return status(422, invalidRequestBody(on, [{ path, message }]));
}

async function answerFacts({ db, workspaceId }: ProjectsAccess, asked: Asked) {
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const { targetLanguages } = project;
  const language = asked.language ?? targetLanguages[0];
  if (language === undefined || !targetLanguages.includes(language)) {
    return invalid('query', 'language', LANGUAGE_MESSAGE);
  }
  const facts = await readFacts(db, project.id, language);
  const answer: FactsAnswer = { project: projectAnswer(project), language, ...facts };
  return answer;
}

function answerRefused(reason: Refusal) {
  switch (reason) {
    case 'project_not_found':
      return projectNotFound();
    case 'not_found':
      return status(404, { error: { code: FACT_NOT_FOUND } });
    case 'no_facts':
      return status(409, { error: { code: FACTS_NONE } });
    case 'language_not_in_project':
      return invalid('body', 'language', LANGUAGE_MESSAGE);
    case 'value_refused':
      return invalid('body', 'set', VALUE_MESSAGE);
    case 'project_busy':
      return status(409, { error: { code: FACTS_BUSY } });
    default:
      return reason satisfies never;
  }
}

async function answerEdit(access: ProjectsAccess, { projectId, language, write }: AskedEdit) {
  const { db, workspaceId, userId } = access;
  const project = await readProject(db, workspaceId, projectId);
  if (project === null) {
    return projectNotFound();
  }
  const outcome = await changeFact(db, {
    projectId: project.id,
    language,
    reason: EDIT_REASON,
    source: { changedBy: 'human', authorId: userId },
    write,
  });
  if (outcome.kind === 'refused') {
    return answerRefused(outcome.reason);
  }
  const answer: FactEditAnswer = { version: outcome.kind === 'changed' ? outcome.version : null };
  return answer;
}

/**
 * The facts of a project of the workspace the access names, and a human's edits of them. No route
 * declares the schema of its answer: an answer that failed one would come back as a rejected
 * request.
 */
export function factsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia()
    .get(
      FACTS_PATH,
      ({ request, params, query }) => answerFacts(access(request), { ...params, ...query }),
      { params: projectParams, query: factsQuery },
    )
    .put(
      CHARACTER_PATH,
      ({ request, params: { projectId, factId: id }, body: { language, set } }) =>
        answerEdit(access(request), { projectId, language, write: { fact: 'character', id, set } }),
      { params: factParams, body: characterEdit },
    )
    .put(
      TERM_PATH,
      ({ request, params: { projectId, factId: id }, body: { language, set } }) =>
        answerEdit(access(request), { projectId, language, write: { fact: 'term', id, set } }),
      { params: factParams, body: termEdit },
    )
    .put(
      ADDRESS_PATH,
      ({ request, params: { projectId, factId: id }, body: { language, set } }) =>
        answerEdit(access(request), { projectId, language, write: { fact: 'address', id, set } }),
      { params: factParams, body: addressEdit },
    );
}
