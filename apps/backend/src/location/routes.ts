import type { FolderProblem } from '@mythori/machine/src/data-folder/index.ts';
import {
  DATABASE_FAILED,
  DATABASE_OPENING,
  type FOLDER_REFUSALS,
  LOCATION_NEEDED,
  LOCATION_NOT_ASKED,
  LOCATION_NOT_RECORDED,
  LOCATION_PATH,
  locationChoice,
} from '@mythori/shared/contract/location.ts';
import { MACHINE_EVENTS_PATH, MACHINE_HELLO_PATH } from '@mythori/shared/contract/machine-link.ts';
import { Elysia, status } from 'elysia';
import type { ChooseOutcome, LocalData } from '../types/location.ts';

// The paths that answer before the database is ready: the app's health, the choice of the data
// folder and the machine's link, which needs no database. Compared as written, so that no other
// spelling of a path the router would still take passes.
const OPEN_PATHS: ReadonlySet<string> = new Set([
  '/api/health',
  LOCATION_PATH,
  MACHINE_HELLO_PATH,
  MACHINE_EVENTS_PATH,
]);

const REFUSAL_CODES: Record<FolderProblem['code'], (typeof FOLDER_REFUSALS)[number]> = {
  not_absolute: 'location.not_absolute',
  bad_name: 'location.bad_name',
  too_long: 'location.too_long',
  program_folder: 'location.program_folder',
  service_folder: 'location.service_folder',
  not_a_folder: 'location.not_a_folder',
  not_writable: 'location.not_writable',
  not_checked: 'location.not_checked',
};

/**
 * Until the database of the data folder is ready, answers every request but those of the open
 * paths with why it cannot be served. A hook on requests runs before routing, so a route added to
 * the app later, and a path no route holds, are covered too. The app uses it after the guard of
 * the local address, whose refusal comes first and whose headers its answer keeps.
 */
export function locationGate(data: LocalData) {
  return new Elysia({ name: 'location-gate' }).onRequest(({ request, set }) => {
    const answer = data.location();
    if (answer.state === 'ready' || OPEN_PATHS.has(new URL(request.url).pathname)) {
      return;
    }
    if (answer.state === 'needed') {
      set.status = 409;
      return { error: { code: LOCATION_NEEDED, suggested: answer.suggested } };
    }
    set.status = 503;
    return { error: { code: answer.state === 'opening' ? DATABASE_OPENING : DATABASE_FAILED } };
  });
}

/** Where the data folder stands, and the choice of one. */
export function locationRoutes(data: LocalData) {
  return new Elysia()
    .get(LOCATION_PATH, () => data.location())
    .post(LOCATION_PATH, async ({ body }) => answerChoice(await data.choose(body.folder)), {
      body: locationChoice,
    });
}

function answerChoice(outcome: ChooseOutcome) {
  switch (outcome.kind) {
    case 'opening':
      return { state: 'opening' as const, folder: outcome.folder };
    case 'not_asked':
      return status(409, { error: { code: LOCATION_NOT_ASKED } });
    case 'refused': {
      // The rest of a problem is its detail: the limit of a path too long, the cause of a failure.
      const { code, ...detail } = outcome.problem;
      return status(422, { error: { code: REFUSAL_CODES[code], ...detail } });
    }
    case 'not_recorded':
      return status(500, { error: { code: LOCATION_NOT_RECORDED, cause: outcome.cause } });
  }
}
