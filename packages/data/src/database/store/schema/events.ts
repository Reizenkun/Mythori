import { bigint, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { workspaces } from './accounts.ts';
import { timestamptz } from './columns.ts';

export const events = pgTable(
  'events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channel: text('channel').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  // Every read of events names its workspace.
  (table) => [index('events_workspace_channel_id').on(table.workspaceId, table.channel, table.id)],
);
