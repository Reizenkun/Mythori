import {
  LINE_BUSY,
  LINE_CHANGED,
  LINE_CLOSED,
  LINE_NOT_FOUND,
  LINE_ORIGINAL_CHANGED,
  LINE_REFUSED,
  LINE_TRANSLATION_PATH,
  lineEdit,
  lineParams,
  PROJECT_NOT_FOUND,
} from '@mythori/shared/contract/projects-api.ts';
import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { EventPayload } from '@mythori/shared/types/events.ts';
import type { LineEdit, LineEditAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { Elysia, status } from 'elysia';
import { reasonOf } from '../errors/index.ts';
import { invalidRequestBody } from '../invalid-request/index.ts';
import { readProject } from '../projects/index.ts';
import { writeTranslation } from './store/translation.ts';
import type { LineWriteAccess } from './types/translation.ts';

const LANGUAGE_MESSAGE = 'The project is not translated into this language.';
const TEXT_MESSAGE = 'The program does not keep this text as a translation.';

/** The place of a line in the project, as the path names it. */
interface LinePlace {
  projectId: string;
  lineId: string;
}

type Refusal = Extract<Awaited<ReturnType<typeof writeTranslation>>, { kind: 'refused' }>;

function answerRefused(refusal: Refusal) {
  switch (refusal.reason) {
    case 'not_found':
      return status(404, { error: { code: LINE_NOT_FOUND } });
    case 'language_not_in_project':
      return status(422, invalidRequestBody('body', [issueOf('language', LANGUAGE_MESSAGE)]));
    case 'text_refused':
      return status(422, invalidRequestBody('body', [issueOf('text', TEXT_MESSAGE)]));
    case 'removed':
    case 'closed_for_translation':
      return status(409, { error: { code: LINE_CLOSED } });
    case 'original_changed':
      return status(409, { error: { code: LINE_ORIGINAL_CHANGED } });
    case 'stale':
      return status(409, { error: { code: LINE_CHANGED } });
    case 'checks_refused':
      return status(422, { error: { code: LINE_REFUSED, checks: refusal.issues } });
    case 'line_busy':
      return status(409, { error: { code: LINE_BUSY } });
    case 'human_line':
      throw new Error("a human's edit was refused as a model's write");
  }
}

function issueOf(path: keyof LineEdit, message: string) {
  return { path, message };
}

/** Tells the pages that show the scene. The text is saved by now: a failure here undoes nothing. */
function tellChanged(
  { hub, workspaceId, onFault }: LineWriteAccess,
  payload: EventPayload<'lines.changed'>,
): void {
  try {
    hub.transient({ workspaceId, channel: LINES_CHANNEL, type: 'lines.changed', payload });
  } catch (error) {
    onFault({ message: `a line was saved, but not every page was told: ${reasonOf(error)}` });
  }
}

async function answerEdit(access: LineWriteAccess, place: LinePlace, edit: LineEdit) {
  const { db, workspaceId, userId } = access;
  const { lineId } = place;
  const { language, text, expectedSeq, sourceRevision, keptAgainst } = edit;
  const project = await readProject(db, workspaceId, place.projectId);
  if (project === null) {
    return status(404, { error: { code: PROJECT_NOT_FOUND } });
  }
  // The path may spell the id in capitals: a page knows the project by the spelling kept here.
  const { id: projectId } = project;
  const outcome = await writeTranslation(db, {
    projectId,
    lineId,
    language,
    text,
    expected: { seq: expectedSeq, sourceRevision },
    source: { changedBy: 'human', authorId: userId, keptAgainst },
  });
  if (outcome.kind === 'refused') {
    return answerRefused(outcome);
  }
  const { seq, sceneId } = outcome;
  // Committed by now, so a page that reads the scene at the event finds the text. The event names
  // a scene: a line without one has no page to tell.
  if (sceneId !== null) {
    tellChanged(access, { projectId, sceneId, language });
  }
  const answer: LineEditAnswer = { translation: { text, seq, lastChangedBy: 'human' } };
  return answer;
}

/**
 * A human's edit of a line's translation, in a project of the workspace the access names. No route
 * declares the schema of its answer: an answer that failed one would come back as a rejected
 * request.
 */
export function lineWriteRoutes(access: (request: Request) => LineWriteAccess) {
  return new Elysia().put(
    LINE_TRANSLATION_PATH,
    ({ request, params, body }) => answerEdit(access(request), params, body),
    { params: lineParams, body: lineEdit },
  );
}
