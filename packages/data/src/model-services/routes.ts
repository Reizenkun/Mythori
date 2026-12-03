import {
  KEY_FOR_NEW_ADDRESS_MESSAGE,
  NEEDS_ADDRESS_MESSAGE,
  needsAddress,
  serviceInput,
  serviceParams,
  serviceUpdate,
} from '@mythori/shared/schemas/model-services.ts';
import type {
  ModelServiceInput,
  ModelServiceUpdate,
} from '@mythori/shared/types/model-services.ts';
import { Elysia, status } from 'elysia';
import { invalidRequestBody } from '../invalid-request/index.ts';
import type { EncryptedServiceKey, MasterKey } from '../keys/index.ts';
import { encryptServiceKey } from '../keys/index.ts';
import { listStoredModels, saveCheck } from './store/check.ts';
import {
  addService,
  changeService,
  findService,
  listServices,
  removeService,
} from './store/services.ts';
import { checkService } from './tools/check-service.ts';
import { cardOf } from './tools/service-card.ts';
import type { ModelServicesAccess, NewService, ServiceChange } from './types/model-services.ts';

const NOT_FOUND = { error: { code: 'service.not_found' } };
const CHANGED = { error: { code: 'service.changed' } };

/** The key as it is stored: encrypted here, so the plain key reaches no store function. */
function storedKeyOf(masterKey: MasterKey, apiKey: string | null): EncryptedServiceKey | null {
  if (apiKey === null) {
    return null;
  }
  return encryptServiceKey(masterKey, apiKey);
}

function changeOf(masterKey: MasterKey, update: ModelServiceUpdate): ServiceChange {
  const change: ServiceChange = {
    name: update.name,
    baseUrl: update.baseUrl,
    structuredMode: update.structuredMode,
  };
  if (update.apiKey !== undefined) {
    change.key = storedKeyOf(masterKey, update.apiKey);
  }
  return change;
}

async function answerList(access: ModelServicesAccess) {
  const services = await listServices(access.db, access.workspaceId);
  return services.map(cardOf);
}

async function answerAdd(access: ModelServicesAccess, input: ModelServiceInput) {
  const service: NewService = {
    name: input.name,
    kind: input.kind,
    baseUrl: input.baseUrl,
    key: storedKeyOf(access.masterKey, input.apiKey),
    structuredMode: input.structuredMode ?? null,
  };
  return cardOf(await addService(access.db, access.workspaceId, service));
}

async function answerChange(access: ModelServicesAccess, id: string, update: ModelServiceUpdate) {
  const stored = await findService(access.db, access.workspaceId, id);
  if (stored === null) {
    return status(404, NOT_FOUND);
  }
  // The kind is fixed at the start, so the address it needs is checked against the stored one.
  const isAddressRemoved = update.baseUrl === null && needsAddress(stored.kind);
  if (isAddressRemoved) {
    const issue = { path: 'baseUrl', message: NEEDS_ADDRESS_MESSAGE };
    return status(422, invalidRequestBody('body', [issue]));
  }
  // A stored key goes only to the address it was given for: one who may change a service but
  // never sees its key could otherwise send it to an address of their own with the next check.
  const isAddressChanged = update.baseUrl !== undefined && update.baseUrl !== stored.baseUrl;
  const isStoredKeyKept = stored.keyCipher !== null && update.apiKey === undefined;
  if (isAddressChanged && isStoredKeyKept) {
    const issue = { path: 'apiKey', message: KEY_FOR_NEW_ADDRESS_MESSAGE };
    return status(422, invalidRequestBody('body', [issue]));
  }
  const change = changeOf(access.masterKey, update);
  const changed = await changeService(access.db, access.workspaceId, id, change);
  if (changed === null) {
    return status(404, NOT_FOUND);
  }
  return cardOf(changed);
}

async function answerRemove(access: ModelServicesAccess, id: string) {
  const outcome = await removeService(access.db, access.workspaceId, id);
  if (outcome.kind === 'not_found') {
    return status(404, NOT_FOUND);
  }
  if (outcome.kind === 'in_use') {
    return status(409, { error: { code: 'service.in_use', fields: outcome.fields } });
  }
  return { ok: true };
}

/** A failed check is a service whose status says so, not a failed request. */
async function answerCheck(access: ModelServicesAccess, id: string) {
  const service = await findService(access.db, access.workspaceId, id);
  if (service === null) {
    return status(404, NOT_FOUND);
  }
  // No transaction is open while the service is asked: saveCheck reads the row again.
  const outcome = await checkService(service, access.masterKey, fetch);
  const saved = await saveCheck(access.db, access.workspaceId, service, outcome);
  if (saved.kind === 'not_found') {
    return status(404, NOT_FOUND);
  }
  if (saved.kind === 'changed') {
    return status(409, CHANGED);
  }
  return cardOf(saved.service);
}

async function answerModels(access: ModelServicesAccess, id: string) {
  const models = await listStoredModels(access.db, access.workspaceId, id);
  if (models === null) {
    return status(404, NOT_FOUND);
  }
  return models;
}

/**
 * The model services of the workspace the access names. No route declares the schema of its
 * answer: an answer that failed one would come back as a rejected request.
 */
export function modelServicesRoutes(access: (request: Request) => ModelServicesAccess) {
  const byId = { params: serviceParams };
  return new Elysia()
    .get('/api/model-services', ({ request }) => answerList(access(request)))
    .post('/api/model-services', ({ request, body }) => answerAdd(access(request), body), {
      body: serviceInput,
    })
    .patch(
      '/api/model-services/:id',
      ({ request, params, body }) => answerChange(access(request), params.id, body),
      { ...byId, body: serviceUpdate },
    )
    .delete(
      '/api/model-services/:id',
      ({ request, params }) => answerRemove(access(request), params.id),
      byId,
    )
    .post(
      '/api/model-services/:id/check',
      ({ request, params }) => answerCheck(access(request), params.id),
      byId,
    )
    .get(
      '/api/model-services/:id/models',
      ({ request, params }) => answerModels(access(request), params.id),
      byId,
    );
}
