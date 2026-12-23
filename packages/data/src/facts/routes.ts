import { FACTS_PATH, factsQuery } from '@mythori/shared/contract/facts-api.ts';
import { PROJECT_NOT_FOUND, projectParams } from '@mythori/shared/contract/projects-api.ts';
import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import type { ProjectsAccess } from '../projects/index.ts';
import { projectAnswer, readProject } from '../projects/index.ts';
import { readFacts } from './store/read.ts';

const LANGUAGE_MESSAGE = 'The project is not translated into this language.';

/** The project the request names, and the language it asks for. */
interface Asked {
  projectId: string;
  /** The project's first when left out. */
  language?: string | undefined;
}

async function answerFacts({ db, workspaceId }: ProjectsAccess, asked: Asked) {
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return status(404, { error: { code: PROJECT_NOT_FOUND } });
  }
  const { targetLanguages } = project;
  const language = asked.language ?? targetLanguages[0];
  if (language === undefined || !targetLanguages.includes(language)) {
    const issue = { path: 'language', message: LANGUAGE_MESSAGE };
    return status(422, invalidRequestBody('query', [issue]));
  }
  const facts = await readFacts(db, project.id, language);
  const answer: FactsAnswer = { project: projectAnswer(project), language, ...facts };
  return answer;
}

/**
 * The facts of a project of the workspace the access names. The route does not declare the schema
 * of its answer: an answer that failed one would come back as a rejected request.
 */
export function factsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia().get(
    FACTS_PATH,
    ({ request, params, query }) => answerFacts(access(request), { ...params, ...query }),
    { params: projectParams, query: factsQuery },
  );
}
