import type { Database, modelChoices } from '../../database/index.ts';

/** A field's choice as the part reads its row. */
export type ChoiceRow = typeof modelChoices.$inferSelect;

/** What the part needs to reach a workspace's choices. */
export interface ModelChoicesAccess {
  db: Database;
  workspaceId: string;
}

/** What became of a choice: the row as written; or a service the workspace does not have, so nothing was written. */
export type SetChoiceOutcome = { kind: 'set'; choice: ChoiceRow } | { kind: 'service_not_found' };
