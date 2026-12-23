import { node } from '@elysiajs/node';
import { type EventsAccess, eventsRoutes } from '@mythori/data/events/index.ts';
import { factsRoutes } from '@mythori/data/facts/index.ts';
import { invalidRequestAnswer } from '@mythori/data/invalid-request/index.ts';
import { type LineWriteAccess, lineWriteRoutes } from '@mythori/data/line-write/index.ts';
import { linesRoutes } from '@mythori/data/lines/index.ts';
import { machineLinkRoutes } from '@mythori/data/machine-link/index.ts';
import { tellReleased } from '@mythori/data/model-calls/index.ts';
import { type ModelChoicesAccess, modelChoicesRoutes } from '@mythori/data/model-choices/index.ts';
import {
  type ModelServicesAccess,
  modelServicesRoutes,
} from '@mythori/data/model-services/index.ts';
import { type ProjectsAccess, projectsRoutes } from '@mythori/data/projects/index.ts';
import { createQueue } from '@mythori/data/queue/index.ts';
import { type RunsAccess, runsRoutes } from '@mythori/data/runs/index.ts';
import { type TranslationAccess, translationRoutes } from '@mythori/data/translation/index.ts';
import {
  type JournalWrite,
  unexpectedErrorAnswer,
  unexpectedErrorResponse,
} from '@mythori/data/unexpected-error/index.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { locationGate, locationRoutes } from './location/routes.ts';
import type { AppBacking } from './location/types/location.ts';
import { writeJournal } from './system/journal.ts';
import { faultJournal } from './tools/journal-text.ts';
import { judgeRequest } from './tools/local-guard.ts';
import type { EscapedErrorAnswer, LocalAddress, RequestFacts } from './types/launch.ts';
import type { OpenData } from './types/open-data.ts';

// How long the window may reuse a preflight's answer; 7200 is the most Chromium keeps.
const PREFLIGHT_MAX_AGE_SECONDS = 7200;

type HeaderSet = Record<string, string>;
type ModelsAccess = ModelServicesAccess & ModelChoicesAccess;

/**
 * The backend's routes behind the guard of the local address and the gate of the data folder,
 * which keeps every route that is not open until the database of the chosen folder is ready.
 */
export function buildApp(
  local: LocalAddress,
  backing: AppBacking,
  journal: JournalWrite = writeJournal,
): AnyElysia {
  const access = (): ModelsAccess => modelsAccessOf(backing, journal);
  // The answers to an unexpected error and to a rejected request come before the guard and every
  // route, because a hook covers only the routes added after it. Elysia's own answers send the
  // error's text and the rejected part back.
  return new Elysia({ adapter: node() })
    .use(unexpectedErrorAnswer(journal))
    .use(invalidRequestAnswer())
    .onRequest(({ request, set }) => {
      const facts = factsOf(request);
      const cors = corsHeaders(facts.origin, local);
      const verdict = judgeRequest(facts, local);
      if (verdict.kind === 'preflight') {
        return preflightResponse(facts, request, cors);
      }
      if (verdict.kind === 'refuse') {
        return Response.json(
          { error: { code: verdict.code } },
          { status: verdict.status, headers: cors },
        );
      }
      Object.assign(set.headers, cors);
    })
    .use(locationGate(backing.data))
    .get('/api/health', () => ({ status: 'ok' }))
    .use(locationRoutes(backing.data))
    .use(machineLinkRoutes())
    .use(modelServicesRoutes(access))
    .use(modelChoicesRoutes(access))
    .use(eventsRoutes(() => eventsAccessOf(backing)))
    .use(runsRoutes(() => runsAccessOf(backing)))
    .use(projectsRoutes(() => projectsAccessOf(backing)))
    .use(linesRoutes(() => projectsAccessOf(backing)))
    .use(factsRoutes(() => projectsAccessOf(backing)))
    .use(lineWriteRoutes(() => lineWriteAccessOf(backing, journal)))
    .use(translationRoutes(() => translationAccessOf(backing)));
}

// Read on each request: the database opens after the app is built, and close() takes it away. The
// gate lets a request by only when it is ready, so it is missing here only when close() ran
// between the gate and the route.
function openDataOf(backing: AppBacking): OpenData {
  const database = backing.data.database();
  if (database === null) {
    throw new Error('the database is not open');
  }
  return database;
}

function modelsAccessOf(backing: AppBacking, journal: JournalWrite): ModelsAccess {
  const { db, hub, account } = openDataOf(backing);
  const onFault = faultJournal(journal);
  const holdsLifted: ModelsAccess['holdsLifted'] = (workspaceId, fields) => {
    for (const field of fields) {
      void tellReleased({ hub, onFault }, { workspaceId, field });
    }
  };
  return { db, workspaceId: account.workspaceId, masterKey: backing.masterKey, holdsLifted };
}

function eventsAccessOf(backing: AppBacking): EventsAccess {
  const { hub, account } = openDataOf(backing);
  return { hub, workspaceId: account.workspaceId };
}

function runsAccessOf(backing: AppBacking): RunsAccess {
  const { db, control, hub, account } = openDataOf(backing);
  return { db, control, hub, workspaceId: account.workspaceId, userId: account.userId };
}

function projectsAccessOf(backing: AppBacking): ProjectsAccess {
  const { db, account } = openDataOf(backing);
  return { db, workspaceId: account.workspaceId, userId: account.userId };
}

function lineWriteAccessOf(backing: AppBacking, journal: JournalWrite): LineWriteAccess {
  const { db, hub, account } = openDataOf(backing);
  const { workspaceId, userId } = account;
  return { db, hub, workspaceId, userId, onFault: faultJournal(journal) };
}

function translationAccessOf(backing: AppBacking): TranslationAccess {
  const { db, control, account } = openDataOf(backing);
  const { workspaceId, userId } = account;
  return { db, queue: createQueue(db), control, workspaceId, userId };
}

/** The answer to an error that escaped the app, with the window's CORS headers. */
export function escapedErrorAnswer(
  local: LocalAddress,
  journal: JournalWrite = writeJournal,
): EscapedErrorAnswer {
  return (request, error) => {
    const answer = unexpectedErrorResponse(journal, request, error);
    const cors = corsHeaders(request.headers.get('origin'), local);
    for (const [name, value] of Object.entries(cors)) {
      answer.headers.set(name, value);
    }
    return answer;
  };
}

function factsOf(request: Request): RequestFacts {
  const headers = request.headers;
  return {
    method: request.method,
    host: headers.get('host'),
    origin: headers.get('origin'),
    token: headers.get(LAUNCH_TOKEN_HEADER),
    requestedMethod: headers.get('access-control-request-method'),
  };
}

// The window reads an answer, a refusal too, only when it names the window's origin.
function corsHeaders(origin: string | null, local: LocalAddress): HeaderSet {
  const isWindow = origin === local.windowOrigin;
  if (!isWindow) {
    return {};
  }
  return { 'access-control-allow-origin': local.windowOrigin, vary: 'origin' };
}

function preflightResponse(facts: RequestFacts, request: Request, cors: HeaderSet): Response {
  const headers = new Headers(cors);
  const requestedHeaders = request.headers.get('access-control-request-headers');
  if (facts.requestedMethod !== null) {
    headers.set('access-control-allow-methods', facts.requestedMethod);
  }
  if (requestedHeaders !== null) {
    headers.set('access-control-allow-headers', requestedHeaders);
  }
  headers.set('access-control-max-age', String(PREFLIGHT_MAX_AGE_SECONDS));
  return new Response(null, { status: 204, headers });
}
