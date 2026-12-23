import {
  DECISION_ROWS_PATH,
  DECISIONS_PATH,
  FACTS_CHANGED,
  FACTS_CHECK_PATH,
  rowsQuery,
} from '@mythori/shared/contract/decisions-api.ts';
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
  NARRATOR_PATH,
  narratorEdit,
  TERM_PATH,
  termEdit,
} from '@mythori/shared/contract/facts-api.ts';
import {
  linesQuery,
  PROJECT_NOT_FOUND,
  projectParams,
  SCENE_NOT_FOUND,
  sceneParams,
} from '@mythori/shared/contract/projects-api.ts';
import { LANGUAGE_QUESTIONS } from '@mythori/shared/schemas/project/decisions.ts';
import type {
  CheckAnswer,
  DecisionsAnswer,
  RowsAnswer,
} from '@mythori/shared/types/project/decisions-api.ts';
import type {
  ChangeAnswer,
  ChangeLinesAnswer,
  ChangesAnswer,
  FactEditAnswer,
  FactsAnswer,
  NarratorAnswer,
} from '@mythori/shared/types/project/facts-api.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import { readScene } from '../lines/index.ts';
import type { ProjectsAccess, ProjectView } from '../projects/index.ts';
import { projectAnswer, readProject } from '../projects/index.ts';
import { changeFact } from './store/change.ts';
import { listChanges, readChange, readChangeLines } from './store/changes-read.ts';
import { checkFacts } from './store/decisions/check.ts';
import { readDecisionGroups, readDecisionRows } from './store/decisions/decisions-read.ts';
import { readFacts, readNarrator } from './store/read.ts';
import type { ChangeView } from './types/changes.ts';
import type { DecisionWindow } from './types/decisions.ts';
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
interface AskedEdit extends Asked {
  write: FactWrite;
}

function projectNotFound() {
  return status(404, { error: { code: PROJECT_NOT_FOUND } });
}

function invalid(on: 'query' | 'body', path: string, message: string) {
  return status(422, invalidRequestBody(on, [{ path, message }]));
}

function sceneNotFound() {
  return status(404, { error: { code: SCENE_NOT_FOUND } });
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

function shownChange<View extends ChangeView>({ at, ...change }: View) {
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

function answerRefused(reason: Refusal, fact?: FactWrite['fact']) {
  switch (reason) {
    case 'project_not_found':
      return projectNotFound();
    case 'not_found':
      // Who narrates is asked for by the scene, not by a fact.
      return fact === 'narrator'
        ? sceneNotFound()
        : status(404, { error: { code: FACT_NOT_FOUND } });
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

async function answerEdit(access: ProjectsAccess, { projectId, write, ...asked }: AskedEdit) {
  const { db, workspaceId, userId } = access;
  const project = await readProject(db, workspaceId, projectId);
  if (project === null) {
    return projectNotFound();
  }
  const { language = project.targetLanguages[0] } = asked;
  if (language === undefined) {
    return answerRefused('language_not_in_project');
  }
  const outcome = await changeFact(db, {
    projectId: project.id,
    language,
    reason: EDIT_REASON,
    source: { changedBy: 'human', authorId: userId },
    write,
  });
  if (outcome.kind === 'refused') {
    return answerRefused(outcome.reason, write.fact);
  }
  const answer: FactEditAnswer =
    outcome.kind === 'changed'
      ? { version: outcome.version, lines: outcome.lines }
      : { version: null, lines: 0 };
  return answer;
}

async function answerNarrator(
  { db, workspaceId }: ProjectsAccess,
  { projectId, sceneId }: { projectId: string; sceneId: string },
) {
  const project = await readProject(db, workspaceId, projectId);
  if (project === null) {
    return projectNotFound();
  }
  const scene = await readScene(db, project.id, sceneId);
  if (scene === null) {
    return sceneNotFound();
  }
  const answer: NarratorAnswer = { narrator: await readNarrator(db, project.id, scene.id) };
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

async function answerDecisions({ db, workspaceId }: ProjectsAccess, projectId: string) {
  const project = await readProject(db, workspaceId, projectId);
  if (project === null) {
    return projectNotFound();
  }
  const { checkedAt, ...decisions } = await readDecisionGroups(db, project.id);
  const answer: DecisionsAnswer = {
    project: projectAnswer(project),
    ...decisions,
    checkedAt: checkedAt?.toISOString() ?? null,
  };
  return answer;
}

/** The decisions of one question about the facts, in the window of places. */
type AskedRows = Asked & Pick<DecisionWindow, 'question' | 'from' | 'to'>;

function answerDecisionRows(access: ProjectsAccess, asked: AskedRows) {
  const { question, from, to } = asked;
  const isOfLanguage = LANGUAGE_QUESTIONS.some((ofLanguage) => ofLanguage === question);
  return answerIn(access, asked, async ({ id: projectId }, viewLanguage) => {
    const language = isOfLanguage ? viewLanguage : null;
    const window = { projectId, question, language, viewLanguage, from, to };
    const answer: RowsAnswer = await readDecisionRows(access.db, window);
    return answer;
  });
}

/** A human's edits of the facts, each of one fact. */
function editsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia()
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
    .put(
      NARRATOR_PATH,
      ({ request, params: { projectId, sceneId }, body: { set } }) =>
        answerEdit(access(request), { projectId, write: { fact: 'narrator', sceneId, set } }),
      { params: sceneParams, body: narratorEdit },
    );
}

/** What the facts of a project lack, as its open decisions tell it. */
function decisionsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia()
    .get(
      DECISIONS_PATH,
      ({ request, params }) => answerDecisions(access(request), params.projectId),
      { params: projectParams },
    )
    .get(
      DECISION_ROWS_PATH,
      ({ request, params, query }) => answerDecisionRows(access(request), { ...params, ...query }),
      { params: projectParams, query: rowsQuery },
    );
}

/**
 * The facts of a project of the workspace the access names, a human's edits of them, the lines
 * their changes touch, the check of what they lack, and the decisions it opened. No route declares
 * the schema of its answer: an answer that failed one would come back as a rejected request.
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
    .get(NARRATOR_PATH, ({ request, params }) => answerNarrator(access(request), params), {
      params: sceneParams,
    })
    .use(editsRoutes(access))
    .post(
      FACTS_CHECK_PATH,
      ({ request, params }) => answerCheck(access(request), params.projectId),
      { params: projectParams },
    )
    .use(decisionsRoutes(access));
}
