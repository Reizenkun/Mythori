import {
  modelChoiceInput,
  modelFieldParams,
  SERVICE_NOT_FOUND_MESSAGE,
} from '@mythori/shared/schemas/model-choices.ts';
import type { ModelChoiceInput, ModelField } from '@mythori/shared/types/model-choices.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import { listChoices, setChoice } from './store/choices.ts';
import { choiceOf, fiveChoices } from './tools/choice-card.ts';
import type { ModelChoicesAccess } from './types/model-choices.ts';

async function answerList(access: ModelChoicesAccess) {
  return fiveChoices(await listChoices(access.db, access.workspaceId));
}

async function answerSet(access: ModelChoicesAccess, field: ModelField, input: ModelChoiceInput) {
  const { db, workspaceId, holdsLifted } = access;
  const outcome = await setChoice(db, workspaceId, field, input);
  if (outcome.kind === 'service_not_found') {
    const issue = { path: 'serviceId', message: SERVICE_NOT_FOUND_MESSAGE };
    return status(422, invalidRequestBody('body', [issue]));
  }
  if (outcome.isHoldLifted) {
    holdsLifted(workspaceId, [field]);
  }
  return choiceOf(outcome.choice);
}

/**
 * The five model fields of the workspace the access names. No route declares the schema of its
 * answer: an answer that failed one would come back as a rejected request.
 */
export function modelChoicesRoutes(access: (request: Request) => ModelChoicesAccess) {
  return new Elysia()
    .get('/api/model-choices', ({ request }) => answerList(access(request)))
    .put(
      '/api/model-choices/:field',
      ({ request, params, body }) => answerSet(access(request), params.field, body),
      { params: modelFieldParams, body: modelChoiceInput },
    );
}
