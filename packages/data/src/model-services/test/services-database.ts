import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { asc, eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { modelChoices, roleHolds } from '../../database/index.ts';

/** How often each field of the workspace was saved. */
export async function counts(db: Database, workspaceId: string): Promise<Record<string, number>> {
  const rows = await db
    .select()
    .from(modelChoices)
    .where(eq(modelChoices.workspaceId, workspaceId));
  return Object.fromEntries(rows.map((row) => [row.field, row.generation]));
}

/** The fields of the workspace that have a hold, by field. */
export async function heldNow(db: Database, workspaceId: string): Promise<ModelField[]> {
  const rows = await db
    .select()
    .from(roleHolds)
    .where(eq(roleHolds.workspaceId, workspaceId))
    .orderBy(asc(roleHolds.field));
  return rows.map((row) => row.field);
}
