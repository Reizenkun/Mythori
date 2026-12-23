import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { modelChoices, modelServiceModels, modelServices } from '../../database/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../model-layer/index.ts';
import type { CheckOutcome, SaveCheckOutcome, ServiceRow } from '../types/model-services.ts';
import {
  findService,
  removeHolds,
  SERVICE_LOCK_WAIT_LIMIT_MS,
  serviceOfWorkspace,
} from './services.ts';

// A statement takes at most 65,535 parameters, four for each model: a chunk stays far below
// that however long a service's list is.
const INSERT_CHUNK_ROWS = 1000;

/** A stored model: what the list said of it, without the id its row keeps apart. */
type StoredInfo = Omit<ModelInfo, 'id'>;

/** One row for each id; of two models with one id, the later one is kept. */
function modelRows(serviceId: string, models: ModelInfo[]) {
  const byId = new Map<string, ModelInfo>();
  for (const model of models) {
    byId.set(model.id, model);
  }
  // now() is the transaction's start: the very value the check's time is written with.
  const fetchedAt = sql`now()`;
  return [...byId.values()].map(({ id, ...info }) => ({
    serviceId,
    modelId: id,
    info,
    listVersion: MODEL_LIST_VERSION,
    fetchedAt,
  }));
}

async function replaceModels(
  transaction: Transaction,
  serviceId: string,
  models: ModelInfo[],
): Promise<void> {
  await transaction.delete(modelServiceModels).where(eq(modelServiceModels.serviceId, serviceId));
  const rows = modelRows(serviceId, models);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
    const chunk = rows.slice(start, start + INSERT_CHUNK_ROWS);
    await transaction.insert(modelServiceModels).values(chunk);
  }
}

function isConnectionChanged(current: ServiceRow, checked: ServiceRow): boolean {
  return (
    current.kind !== checked.kind ||
    current.baseUrl !== checked.baseUrl ||
    current.keyCipher !== checked.keyCipher
  );
}

function statusOf(outcome: CheckOutcome) {
  const checkedAt = sql`now()`;
  if (outcome.status === 'ok') {
    return { status: 'ok' as const, statusDetail: null, checkedAt };
  }
  return { status: 'error' as const, statusDetail: outcome.failure, checkedAt };
}

/** Removes the holds of the fields that chose the service. Gives the fields that had one, by field. */
async function removeHoldsOf(transaction: Transaction, service: ServiceRow): Promise<ModelField[]> {
  const { workspaceId } = service;
  const choices = await transaction
    .select({ field: modelChoices.field })
    .from(modelChoices)
    .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.serviceId, service.id)))
    .orderBy(asc(modelChoices.field))
    .for('share');
  const fields = choices.map((choice) => choice.field);
  return await removeHolds(transaction, workspaceId, fields);
}

/**
 * Saves what a check of the service found, with the row read again under a lock: a service
 * removed meanwhile is not found, and one whose kind, address or key changed since the check
 * read it is changed. Neither gets anything written. A good check replaces the list of models;
 * a failed one keeps the last good list.
 *
 * A check that passes also removes the holds of the fields that chose the service, of any reason,
 * in the same transaction: someone who set a thing right at the service itself says so by the
 * check. The choices are read `for share`, so a field cannot be moved to another service between
 * the reading and the removal, and no hold of another service's failure is removed. The calls of
 * those fields go again, as many at once as the role allows and each after its turn at the
 * service's gate, which keeps its pause; the first that fails writes the hold again. The check
 * counts no save: an attempt under way keeps the model it read, though the list it was read from
 * was replaced, and a call under way may still write its hold.
 */
export function saveCheck(
  db: Database,
  workspaceId: string,
  checked: ServiceRow,
  outcome: CheckOutcome,
): Promise<SaveCheckOutcome> {
  return db.transaction(async (transaction) => {
    const [current] = await transaction
      .select()
      .from(modelServices)
      .where(serviceOfWorkspace(workspaceId, checked.id))
      .for('update');
    if (current === undefined) {
      return { kind: 'not_found' };
    }
    if (isConnectionChanged(current, checked)) {
      return { kind: 'changed' };
    }
    if (outcome.status === 'ok') {
      await replaceModels(transaction, checked.id, outcome.models);
    }
    const [saved] = await transaction
      .update(modelServices)
      .set(statusOf(outcome))
      .where(serviceOfWorkspace(workspaceId, checked.id))
      .returning();
    if (saved === undefined) {
      throw new Error('the model service locked for the check was not updated');
    }
    if (saved.status !== 'ok') {
      return { kind: 'saved', service: saved, lifted: [] };
    }
    // From here on the save waits for rows that calls and saves of a choice lock: each wait is
    // limited. The wait for the service's row above is as it was.
    await transaction.execute(sql.raw(`set local lock_timeout = ${SERVICE_LOCK_WAIT_LIMIT_MS}`));
    return { kind: 'saved', service: saved, lifted: await removeHoldsOf(transaction, saved) };
  });
}

/** The service's stored models by id; null when the workspace has no such service. */
export async function listStoredModels(
  db: Database,
  workspaceId: string,
  id: string,
): Promise<ModelInfo[] | null> {
  const service = await findService(db, workspaceId, id);
  if (service === null) {
    return null;
  }
  const rows = await db
    .select({ modelId: modelServiceModels.modelId, info: modelServiceModels.info })
    .from(modelServiceModels)
    .where(eq(modelServiceModels.serviceId, service.id))
    .orderBy(asc(modelServiceModels.modelId));
  // The rows hold only what saveCheck wrote: a model without its id.
  return rows.map((row) => ({ id: row.modelId, ...(row.info as StoredInfo) }));
}
