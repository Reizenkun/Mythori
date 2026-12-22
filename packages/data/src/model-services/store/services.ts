import { randomUUIDv7 } from 'node:crypto';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { modelChoices, modelServices, roleHolds } from '../../database/index.ts';
import type { EncryptedServiceKey } from '../../keys/index.ts';
import type {
  ChangeOutcome,
  NewService,
  RemoveOutcome,
  ServiceChange,
  ServiceRow,
} from '../types/model-services.ts';

/**
 * How long a change of a service waits for a row another transaction holds, the service's, that of
 * a field's choice of it or that of the field's hold, before it gives up with PostgreSQL's error
 * 55P03. Without a limit, a transaction that holds the row and never ends would hold the request
 * for ever, with nothing on the screen.
 *
 * The save of a check waits for the service's own row with no limit. When the check passed, it then
 * waits with this limit for the rows of the fields' choices and holds.
 *
 * The limit holds for each lock such a save waits for: behind several holders it can wait longer
 * than this in all.
 */
export const SERVICE_LOCK_WAIT_LIMIT_MS = 5_000;

type ServiceColumns = Partial<typeof modelServices.$inferInsert>;

// A check of another address or key says nothing of the service now: it is to be checked again.
const UNCHECKED: ServiceColumns = { status: 'unchecked', statusDetail: null, checkedAt: null };

/** The service of the id, if it is one of the workspace's. */
export function serviceOfWorkspace(workspaceId: string, id: string): SQL | undefined {
  return and(eq(modelServices.workspaceId, workspaceId), eq(modelServices.id, id));
}

function keyColumns(key: EncryptedServiceKey | null): ServiceColumns {
  return { keyCipher: key?.cipher ?? null, keyHint: key?.hint ?? null };
}

/** The columns a change sets; drizzle leaves out a column whose value is undefined. */
function columnsOf(change: ServiceChange): ServiceColumns {
  const isConnectionChanged = change.baseUrl !== undefined || change.key !== undefined;
  const key = change.key === undefined ? {} : keyColumns(change.key);
  const status = isConnectionChanged ? UNCHECKED : {};
  return {
    name: change.name,
    baseUrl: change.baseUrl,
    structuredMode: change.structuredMode,
    ...key,
    ...status,
  };
}

/** The workspace's services in the order they were added. */
export function listServices(db: Database, workspaceId: string): Promise<ServiceRow[]> {
  return db
    .select()
    .from(modelServices)
    .where(eq(modelServices.workspaceId, workspaceId))
    .orderBy(asc(modelServices.createdAt), asc(modelServices.id));
}

export async function findService(
  db: Database,
  workspaceId: string,
  id: string,
): Promise<ServiceRow | null> {
  const [service] = await db
    .select()
    .from(modelServices)
    .where(serviceOfWorkspace(workspaceId, id));
  return service ?? null;
}

/** Adds the service to the workspace, unchecked. */
export async function addService(
  db: Database,
  workspaceId: string,
  service: NewService,
): Promise<ServiceRow> {
  const [added] = await db
    .insert(modelServices)
    .values({
      id: randomUUIDv7(),
      workspaceId,
      name: service.name,
      kind: service.kind,
      baseUrl: service.baseUrl,
      structuredMode: service.structuredMode,
      ...keyColumns(service.key),
    })
    .returning();
  if (added === undefined) {
    throw new Error('the model service was not inserted');
  }
  return added;
}

/**
 * A stored key goes only to the address it was given for: one who may change a service but never
 * sees its key could otherwise send it to an address of their own with the next check. So a new
 * address, none included, takes a key in the same change: a new one, the same one, or none. The
 * same address again is no change of it.
 */
function isKeyNeeded(current: ServiceRow, change: ServiceChange): boolean {
  const isAddressChanged = change.baseUrl !== undefined && change.baseUrl !== current.baseUrl;
  const isStoredKeyKept = current.keyCipher !== null && change.key === undefined;
  return isAddressChanged && isStoredKeyKept;
}

/**
 * Sets the fields the change names. A change that names the address or the key makes the
 * service unchecked, whatever the new value; the list of models stays until the next good check.
 * A new address that needs a key and has none writes nothing.
 *
 * A change that names the address, the key or the answer mode is a save of the settings of every
 * field that chose the service: each counts it, and the hold of each is removed in the same
 * transaction.
 */
export function changeService(
  db: Database,
  workspaceId: string,
  id: string,
  change: ServiceChange,
): Promise<ChangeOutcome> {
  // Copied before any wait: a caller that changes what it gave meanwhile changes nothing here.
  const asked = structuredClone(change);
  return db.transaction(async (transaction) => {
    // Limits each wait for a lock in the rest of the transaction; the command refuses a bound
    // parameter, so its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${SERVICE_LOCK_WAIT_LIMIT_MS}`));
    // The lock holds back another change of the service until this one ends, so the rule on its
    // key is decided on the row as it is: a key set meanwhile is seen here. Every writer takes
    // its locks in the same order: the service's row, the choice's row, the hold's row.
    const [current] = await transaction
      .select()
      .from(modelServices)
      .where(serviceOfWorkspace(workspaceId, id))
      .for('update');
    if (current === undefined) {
      return { kind: 'not_found' };
    }
    if (isKeyNeeded(current, asked)) {
      return { kind: 'key_needed' };
    }
    const [changed] = await transaction
      .update(modelServices)
      .set(columnsOf(asked))
      .where(serviceOfWorkspace(workspaceId, id))
      .returning();
    if (changed === undefined) {
      throw new Error('the model service locked for the change was not updated');
    }
    const lifted = hasCallSetting(asked) ? await liftHolds(transaction, changed) : [];
    return { kind: 'changed', service: changed, lifted };
  });
}

/** Whether the change names a setting the calls of the service are made with. */
function hasCallSetting(change: ServiceChange): boolean {
  return (
    change.baseUrl !== undefined || change.key !== undefined || change.structuredMode !== undefined
  );
}

/**
 * Counts a save of the settings of each field that chose the service, and removes those fields'
 * holds. Gives the fields that had one, by field.
 */
async function liftHolds(transaction: Transaction, service: ServiceRow): Promise<ModelField[]> {
  const { workspaceId } = service;
  const saved = await transaction
    .update(modelChoices)
    .set({ generation: sql`${modelChoices.generation} + 1` })
    .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.serviceId, service.id)))
    .returning({ field: modelChoices.field });
  const fields = saved.map((choice) => choice.field);
  return await removeHolds(transaction, workspaceId, fields);
}

/**
 * Removes the holds of those fields of the workspace and gives the fields that had one, by field.
 * With no field it sends nothing. The caller has locked the fields' choices: no field is moved to
 * another service between its reading and this.
 */
export async function removeHolds(
  transaction: Transaction,
  workspaceId: string,
  fields: readonly ModelField[],
): Promise<ModelField[]> {
  if (fields.length === 0) {
    return [];
  }
  const lifted = await transaction
    .delete(roleHolds)
    .where(and(eq(roleHolds.workspaceId, workspaceId), inArray(roleHolds.field, fields)))
    .returning({ field: roleHolds.field });
  return lifted.map((hold) => hold.field).sort();
}

/** Removes a service no model field has chosen; its models go with it. */
export function removeService(
  db: Database,
  workspaceId: string,
  id: string,
): Promise<RemoveOutcome> {
  return db.transaction(async (transaction) => {
    // The lock holds back a new choice of the service until the removal ends: the choice's
    // foreign key waits on the row, and then finds it gone.
    const [service] = await transaction
      .select({ id: modelServices.id })
      .from(modelServices)
      .where(serviceOfWorkspace(workspaceId, id))
      .for('update');
    if (service === undefined) {
      return { kind: 'not_found' };
    }
    const choices = await transaction
      .select({ field: modelChoices.field })
      .from(modelChoices)
      .where(and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.serviceId, id)))
      .orderBy(asc(modelChoices.field));
    if (choices.length > 0) {
      return { kind: 'in_use', fields: choices.map((choice) => choice.field) };
    }
    await transaction.delete(modelServices).where(serviceOfWorkspace(workspaceId, id));
    return { kind: 'removed' };
  });
}
