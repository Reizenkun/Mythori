import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { modelChoices, modelServices } from '../../database/index.ts';
import type { EncryptedServiceKey } from '../../keys/index.ts';
import type {
  ChangeOutcome,
  NewService,
  RemoveOutcome,
  ServiceChange,
  ServiceRow,
} from '../types/model-services.ts';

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
 */
export function changeService(
  db: Database,
  workspaceId: string,
  id: string,
  change: ServiceChange,
): Promise<ChangeOutcome> {
  return db.transaction(async (transaction) => {
    // The lock holds back another change of the service until this one ends, so the rule on its
    // key is decided on the row as it is: a key set meanwhile is seen here.
    const [current] = await transaction
      .select()
      .from(modelServices)
      .where(serviceOfWorkspace(workspaceId, id))
      .for('update');
    if (current === undefined) {
      return { kind: 'not_found' };
    }
    if (isKeyNeeded(current, change)) {
      return { kind: 'key_needed' };
    }
    const [changed] = await transaction
      .update(modelServices)
      .set(columnsOf(change))
      .where(serviceOfWorkspace(workspaceId, id))
      .returning();
    if (changed === undefined) {
      throw new Error('the model service locked for the change was not updated');
    }
    return { kind: 'changed', service: changed };
  });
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
