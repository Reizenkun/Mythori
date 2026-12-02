import { settingScope } from '@mythori/shared/schemas/settings.ts';
import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { oneOf, timestamptz, word } from './columns.ts';

export const settings = pgTable(
  'settings',
  {
    scopeType: word('scope_type', settingScope.options).notNull(),
    // Empty for a setting of the whole program: a key column cannot hold NULL.
    scopeId: text('scope_id').notNull().default(''),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scopeType, table.scopeId, table.key] }),
    check('settings_scope_type_check', oneOf(table.scopeType, settingScope.options)),
    check('settings_scope_id_check', sql`(${table.scopeType} = 'app') = (${table.scopeId} = '')`),
  ],
);
