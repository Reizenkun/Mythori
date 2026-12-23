import { promptNameKind } from '@mythori/shared/schemas/project/prompt-names.ts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { oneOf, word } from '../columns.ts';
import { projectLanguages, projects } from './projects.ts';

/**
 * The names and terms a translator's prompt lists: a copy for reading, replaced whole for one
 * language of a project at a time.
 */
export const promptNames = pgTable(
  'prompt_names',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    language: text('language').notNull(),
    // The place in the order a prompt lists them.
    position: integer('position').notNull(),
    kind: word('kind', promptNameKind.options).notNull(),
    source: text('source').notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    // Empty when no translation is agreed.
    target: text('target'),
    note: text('note'),
    // For a character whom the lines only name.
    mentionNote: text('mention_note'),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.language, table.position] }),
    check('prompt_names_kind_check', oneOf(table.kind, promptNameKind.options)),
    check('prompt_names_position_check', sql`${table.position} >= 0`),
    foreignKey({
      name: 'prompt_names_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);
