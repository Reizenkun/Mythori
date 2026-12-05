import { node } from '@elysiajs/node';
import { invalidRequestAnswer } from '@mythori/data/invalid-request/index.ts';
import { machineLinkRoutes } from '@mythori/data/machine-link/index.ts';
import {
  type JournalWrite,
  unexpectedErrorAnswer,
  unexpectedErrorResponse,
} from '@mythori/data/unexpected-error/index.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { type AnyElysia, Elysia } from 'elysia';
import { writeJournal } from './system/journal.ts';
import { judgeRequest } from './tools/local-guard.ts';
import type { EscapedErrorAnswer, LocalAddress, RequestFacts } from './types/launch.ts';

// How long the window may reuse a preflight's answer; 7200 is the most Chromium keeps.
const PREFLIGHT_MAX_AGE_SECONDS = 7200;

type HeaderSet = Record<string, string>;

/** The backend's routes behind the guard of the local address. */
export function buildApp(local: LocalAddress, journal: JournalWrite = writeJournal): AnyElysia {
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
    .get('/api/health', () => ({ status: 'ok' }))
    .use(machineLinkRoutes());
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
