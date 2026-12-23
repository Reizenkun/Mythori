import { FACTS_CHANGED, FACTS_CHECK_PATH } from '@mythori/shared/contract/decisions-api.ts';
import {
  ADDRESS_PATH,
  addressEdit,
  CHARACTER_PATH,
  changeParams,
  characterEdit,
  FACT_CHANGE_LINES_PATH,
  FACT_CHANGE_NOT_FOUND,
  FACT_CHANGE_PATH,
  FACT_CHANGES_PATH,
  FACT_NOT_FOUND,
  FACTS_BUSY,
  FACTS_NONE,
  FACTS_PATH,
  factParams,
  factsQuery,
  TERM_PATH,
  termEdit,
} from '@mythori/shared/contract/facts-api.ts';
import {
  linesQuery,
  PROJECT_NOT_FOUND,
  projectParams,
} from '@mythori/shared/contract/projects-api.ts';
import type { CheckAnswer } from '@mythori/shared/types/project/decisions-api.ts';
import type {
  ChangeAnswer,
  ChangeLinesAnswer,
  ChangesAnswer,
  FactEditAnswer,
  FactsAnswer,
  ChangeView as ShownChange,
} from '@mythori/shared/types/project/facts-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import type { ProjectsAccess, ProjectView } from '../projects/index.ts';
import { projectAnswer, readProject } from '../projects/index.ts';
import { changeFact } from './store/change.ts';
import { listChanges, readChange, readChangeLines } from './store/changes-read.ts';
import { checkFacts } from './store/decisions/check.ts';
import { readFacts } from './store/read.ts';
import type { ChangeView } from './types/changes.ts';
import type { FactWrite } from './types/facts.ts';

const LANGUAGE_MESSAGE = 'The project is not translated into this language.';
const VALUE_MESSAGE = 'The program does not keep this value.';

/** Why the facts changed, as their history keeps it: a human edited one on its page. */
const EDIT_REASON = 'edit';

type Refusal = Extract<
  Awaited<ReturnType<typeof changeFact | typeof checkFacts>>,
  { kind: 'refused' }
>['reason'];

/** The project the request names, and the language it asks for. */
interface Asked {
  projectId: string;
  /** The project's first when left out. */
  language?: string | undefined;
}

/** The change of the project's facts that made the version. */
interface AskedChange extends Asked {
  version: number;
}

interface AskedChangeLines extends AskedChange {
  from: number;
  to: number;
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

function changeNotFound() {
  return status(404, { error: { code: FACT_CHANGE_NOT_FOUND } });
}

/** What `read` gives for the project and the language the request asks for, or why neither is. */
async function answerIn<Answer>(
  { db, workspaceId }: ProjectsAccess,
  asked: Asked,
  read: (project: ProjectView, language: string) => Promise<Answer>,
) {
  const project = await readProject(db, workspaceId, asked.projectId);
  if (project === null) {
    return projectNotFound();
  }
  const { targetLanguages } = project;
  const language = asked.language ?? targetLanguages[0];
  if (language === undefined || !targetLanguages.includes(language)) {
    return invalid('query', 'language', LANGUAGE_MESSAGE);
  }
  return await read(project, language);
}

function answerFacts(access: ProjectsAccess, asked: Asked) {
  return answerIn(access, asked, async (project, language) => {
    const facts = await readFacts(access.db, project.id, language);
    const answer: FactsAnswer = { project: projectAnswer(project), language, ...facts };
    return answer;
  });
}

function shownChange({ at, ...change }: ChangeView): ShownChange {
  return { ...change, at: at.getTime() };
}

function answerChanges(access: ProjectsAccess, asked: Asked) {
  return answerIn(access, asked, async (project, language) => {
    const changes = await listChanges(access.db, project.id, language);
    const answer: ChangesAnswer = {
      project: projectAnswer(project),
      language,
      changes: changes.map(shownChange),
    };
    return answer;
  });
}

function answerChange(access: ProjectsAccess, asked: AskedChange) {
  return answerIn(access, asked, async (project, language) => {
    const change = await readChange(access.db, project.id, language, asked.version);
    if (change === null) {
      return changeNotFound();
    }
    const shown = shownChange(change);
    const answer: ChangeAnswer = { project: projectAnswer(project), language, change: shown };
    return answer;
  });
}

function answerChangeLines(access: ProjectsAccess, asked: AskedChangeLines) {
  const { version, from, to } = asked;
  return answerIn(access, asked, async ({ id: projectId }, language) => {
    if ((await readChange(access.db, projectId, language, version)) === null) {
      return changeNotFound();
    }
    const window = { projectId, language, version, from, to };
    const answer: ChangeLinesAnswer = {
      language,
      lines: await readChangeLines(access.db, window),
    };
    return answer;
  });
}

function answerRefused(reason: Refusal) {
  switch (reason) {
    case 'project_not_found':
      return projectNotFound();
    case 'not_found':
      return status(404, { error: { code: FACT_NOT_FOUND } });
    case 'no_facts':
      return status(409, { error: { code: FACTS_NONE } });
    case 'facts_changed':
      return status(409, { error: { code: FACTS_CHANGED } });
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
  const answer: FactEditAnswer =
    outcome.kind === 'changed'
      ? { version: outcome.version, lines: outcome.lines }
      : { version: null, lines: 0 };
  return answer;
}

async function answerCheck({ db, workspaceId }: ProjectsAccess, projectId: string) {
  const project = await readProject(db, workspaceId, projectId);
  if (project === null) {
    return projectNotFound();
  }
  const outcome = await checkFacts(db, project.id);
  if (outcome.kind === 'refused') {
    return answerRefused(outcome.reason);
  }
  const { opened, settled, open } = outcome;
  const answer: CheckAnswer = { opened, settled, open };
  return answer;
}

/**
 * The facts of a project of the workspace the access names, a human's edits of them, the lines
 * their changes touch, and the check of what they lack. No route declares the schema of its
 * answer: an answer that failed one would come back as a rejected request.
 */
export function factsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia()
    .get(
      FACTS_PATH,
      ({ request, params, query }) => answerFacts(access(request), { ...params, ...query }),
      { params: projectParams, query: factsQuery },
    )
    .get(
      FACT_CHANGES_PATH,
      ({ request, params, query }) => answerChanges(access(request), { ...params, ...query }),
      { params: projectParams, query: factsQuery },
    )
    .get(
      FACT_CHANGE_PATH,
      ({ request, params, query }) => answerChange(access(request), { ...params, ...query }),
      { params: changeParams, query: factsQuery },
    )
    .get(
      FACT_CHANGE_LINES_PATH,
      ({ request, params, query }) => answerChangeLines(access(request), { ...params, ...query }),
      { params: changeParams, query: linesQuery },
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
    )
    .post(
      FACTS_CHECK_PATH,
      ({ request, params }) => answerCheck(access(request), params.projectId),
      { params: projectParams },
    );
}
