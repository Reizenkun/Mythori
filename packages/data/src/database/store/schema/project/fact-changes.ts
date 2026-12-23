import { changedBy } from '@mythori/shared/schemas/project/projects.ts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../accounts.ts';
import { isJson, oneOf, timestamptz, word } from '../columns.ts';
import { facts } from './facts.ts';
import { lines } from './lines.ts';
import { projectLanguages, projects } from './projects.ts';

/**
 * What was changed of a fact, and by whom: a row for what the original says of it, and one for
 * each language. The rows of one change have one version, the project's version of its facts from
 * then on.
 */
export const factChanges = pgTable(
  'fact_changes',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    factId: uuid('fact_id').notNull(),
    // Empty for what the original says of the fact, which is one for every language.
    language: text('language'),
    // The fields that were changed, with what they held before. Empty when the fact had no row in
    // the language yet.
    before: jsonb('before').$type<Record<string, unknown>>(),
    // The same fields, with what they hold since.
    after: jsonb('after').$type<Record<string, unknown>>().notNull(),
    reason: text('reason').notNull(),
    changedBy: word('changed_by', changedBy.options).notNull(),
    authorId: uuid('author_id').references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('fact_changes_version_check', sql`${table.version} >= 1`),
    check('fact_changes_before_check', isJson(table.before, 'object')),
    check('fact_changes_after_check', isJson(table.after, 'object')),
    check('fact_changes_changed_by_check', oneOf(table.changedBy, changedBy.options)),
    // What a human wrote or asked for names the human; what a model did by itself names none.
    check(
      'fact_changes_author_check',
      sql`(${table.changedBy} = 'model') = (${table.authorId} is null)`,
    ),
    unique('fact_changes_project_id_id_unique').on(table.projectId, table.id),
    index('fact_changes_project_version').on(table.projectId, table.version),
    // A change of a fact has one row for the original and one for each language. Two indexes: one
    // over the language alone would take two empty languages for different ones.
    uniqueIndex('fact_changes_version_fact_original')
      .on(table.projectId, table.version, table.factId)
      .where(sql`${table.language} is null`),
    uniqueIndex('fact_changes_version_fact_language')
      .on(table.projectId, table.version, table.factId, table.language)
      .where(sql`${table.language} is not null`),
    // Deletes nothing with it: a fact that has a history is not deleted under it.
    foreignKey({
      name: 'fact_changes_fact_fk',
      columns: [table.projectId, table.factId],
      foreignColumns: [facts.projectId, facts.id],
    }),
    foreignKey({
      name: 'fact_changes_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);

/** The lines a change of a fact touches, each with the language whose translation it touches. */
export const factChangeLines = pgTable(
  'fact_change_lines',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    changeId: uuid('change_id').notNull(),
    lineId: uuid('line_id').notNull(),
    language: text('language').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.changeId, table.lineId, table.language] }),
    index('fact_change_lines_project_language_line').on(
      table.projectId,
      table.language,
      table.lineId,
    ),
    foreignKey({
      name: 'fact_change_lines_change_fk',
      columns: [table.projectId, table.changeId],
      foreignColumns: [factChanges.projectId, factChanges.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fact_change_lines_line_fk',
      columns: [table.projectId, table.lineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
    foreignKey({
      name: 'fact_change_lines_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);
