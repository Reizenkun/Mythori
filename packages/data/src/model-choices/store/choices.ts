import type { ModelChoiceInput, ModelField } from '@mythori/shared/types/model-choices.ts';
import { and, asc, eq, ne, type SQL, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { modelChoices, modelServices, roleHolds } from '../../database/index.ts';
import type { HoldReason } from '../../model-calls/index.ts';
import type { ChoiceRow, SetChoiceOutcome } from '../types/model-choices.ts';

/**
 * How long a choice waits for a row another transaction holds, its service's, its field's or that
 * of the field's hold, before it gives up with PostgreSQL's error 55P03. Without a limit, a
 * transaction that holds the row and never ends would hold the request for ever, with nothing on
 * the screen.
 */
export const CHOICE_LOCK_WAIT_LIMIT_MS = 5000;

/** The reason of the hold of a field with no model to call. */
const NO_MODEL_REASON: HoldReason = 'no_model';

/** The workspace's choices: a row for each field ever chosen, a cleared one included. */
export function listChoices(db: Database, workspaceId: string): Promise<ChoiceRow[]> {
  return db
    .select()
    .from(modelChoices)
    .where(eq(modelChoices.workspaceId, workspaceId))
    .orderBy(asc(modelChoices.field));
}

/** The field's count of saves; 0 for a field that was never saved. */
export async function generationOf(
  db: Database,
  workspaceId: string,
  field: ModelField,
): Promise<number> {
  const [choice] = await db
    .select({ generation: modelChoices.generation })
    .from(modelChoices)
    .where(isOfField(workspaceId, field));
  return choice?.generation ?? 0;
}

/**
 * The same, read `for share`: a save of the field waits until the transaction ends, and one under
 * way is waited for. A lock that lets a save by (`for key share`) would not do. A field never
 * saved has no row to lock: its first save is not held back.
 */
export async function generationHeld(
  transaction: Transaction,
  workspaceId: string,
  field: ModelField,
): Promise<number> {
  const [choice] = await transaction
    .select({ generation: modelChoices.generation })
    .from(modelChoices)
    .where(isOfField(workspaceId, field))
    .for('share');
  return choice?.generation ?? 0;
}

function isOfField(workspaceId: string, field: ModelField): SQL | undefined {
  return and(eq(modelChoices.workspaceId, workspaceId), eq(modelChoices.field, field));
}

/**
 * Sets the field's choice whole: its service, its model and the settings it is called with. A
 * choice of neither clears the field and keeps its row. A service the workspace does not have
 * writes nothing.
 *
 * The save counts itself and removes the field's hold in the same transaction: a hold is of
 * settings that are gone. The hold of a field with no model stays when the field still has none.
 */
export function setChoice(
  db: Database,
  workspaceId: string,
  field: ModelField,
  input: ModelChoiceInput,
): Promise<SetChoiceOutcome> {
  return db.transaction(async (transaction) => {
    // Limits each wait for a lock in the rest of the transaction, the write included; the
    // command refuses a bound parameter, so its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${CHOICE_LOCK_WAIT_LIMIT_MS}`));
    if (input.serviceId !== null) {
      // The lock holds back a removal of the service until the choice is written, and waits for
      // one in flight, which then leaves no service to find.
      const [service] = await transaction
        .select({ id: modelServices.id })
        .from(modelServices)
        .where(
          and(eq(modelServices.workspaceId, workspaceId), eq(modelServices.id, input.serviceId)),
        )
        .for('key share');
      if (service === undefined) {
        return { kind: 'service_not_found' };
      }
    }
    const choice = { serviceId: input.serviceId, modelId: input.modelId, params: input.params };
    const [written] = await transaction
      .insert(modelChoices)
      .values({ workspaceId, field, ...choice, generation: 1 })
      .onConflictDoUpdate({
        target: [modelChoices.workspaceId, modelChoices.field],
        set: { ...choice, generation: sql`${modelChoices.generation} + 1` },
      })
      .returning();
    if (written === undefined) {
      throw new Error('the model choice was not written');
    }
    return { kind: 'set', choice: written, isHoldLifted: await liftHold(transaction, written) };
  });
}

/** Removes the hold of the field as it is chosen now; false when there was none to remove. */
async function liftHold(transaction: Transaction, choice: ChoiceRow): Promise<boolean> {
  const isStillMissing = choice.modelId === null;
  const lifted = await transaction
    .delete(roleHolds)
    .where(
      and(
        eq(roleHolds.workspaceId, choice.workspaceId),
        eq(roleHolds.field, choice.field),
        isStillMissing ? ne(roleHolds.reason, NO_MODEL_REASON) : undefined,
      ),
    )
    .returning({ field: roleHolds.field });
  return lifted.length === 1;
}
