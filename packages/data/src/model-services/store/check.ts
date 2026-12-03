import { asc, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { modelServiceModels, modelServices } from '../../database/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import { MODEL_LIST_VERSION } from '../../model-layer/index.ts';
import type { CheckOutcome, SaveCheckOutcome, ServiceRow } from '../types/model-services.ts';
import { findService, serviceOfWorkspace } from './services.ts';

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

/**
 * Saves what a check of the service found, with the row read again under a lock: a service
 * removed meanwhile is not found, and one whose kind, address or key changed since the check
 * read it is changed. Neither gets anything written. A good check replaces the list of models;
 * a failed one keeps the last good list.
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
    return { kind: 'saved', service: saved };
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
