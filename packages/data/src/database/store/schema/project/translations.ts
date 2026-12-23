import { changedBy } from '@mythori/shared/schemas/project/projects.ts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../accounts.ts';
import { oneOf, timestamptz, word } from '../columns.ts';
import { jobs } from '../work.ts';
import { lines } from './lines.ts';
import { projectLanguages, projects } from './projects.ts';

/** The translation a line has now in each language: the text of its newest version. */
export const lineTranslations = pgTable(
  'line_translations',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    lineId: uuid('line_id').notNull(),
    language: text('language').notNull(),
    // Empty for a translation that was cleared.
    text: text('text'),
    // The number of the version the text is of.
    currentSeq: integer('current_seq').notNull(),
    lastChangedBy: word('last_changed_by', changedBy.options).notNull(),
    // The revision of the original it was made from; empty when that original is not kept.
    sourceRevision: integer('source_revision'),
    // The version of the project's facts it was made by; empty for one made while the facts were
    // not kept here, as every imported one is.
    factsVersion: integer('facts_version'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.lineId, table.language] }),
    check('line_translations_last_changed_by_check', oneOf(table.lastChangedBy, changedBy.options)),
    check('line_translations_current_seq_check', sql`${table.currentSeq} >= 1`),
    check('line_translations_source_revision_check', sql`${table.sourceRevision} >= 1`),
    check('line_translations_facts_version_check', sql`${table.factsVersion} >= 0`),
    index('line_translations_project_language').on(table.projectId, table.language),
    // For the reads that want only the lines whose last change is not a model's.
    index('line_translations_not_by_model')
      .on(table.projectId, table.language)
      .where(sql`${table.lastChangedBy} <> 'model'`),
    foreignKey({
      name: 'line_translations_line_fk',
      columns: [table.projectId, table.lineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
    foreignKey({
      name: 'line_translations_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);

/** Every translation a line has had, the present one among them. */
export const lineTranslationVersions = pgTable(
  'line_translation_versions',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    lineId: uuid('line_id').notNull(),
    language: text('language').notNull(),
    seq: integer('seq').notNull(),
    // Empty for a translation that was cleared.
    text: text('text'),
    changedBy: word('changed_by', changedBy.options).notNull(),
    authorId: uuid('author_id').references(() => users.id),
    modelId: text('model_id'),
    // A version outlives the job that wrote it.
    jobId: bigint('job_id', { mode: 'number' }).references(() => jobs.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    // The revision of the original it was made from; empty when that original is not kept.
    sourceRevision: integer('source_revision'),
    // The version of the project's facts it was made by; empty for one made while the facts were
    // not kept here, as every imported one is.
    factsVersion: integer('facts_version'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('line_translation_versions_changed_by_check', oneOf(table.changedBy, changedBy.options)),
    // What a human wrote or asked for names the human; what a model did by itself names none.
    check(
      'line_translation_versions_author_check',
      sql`(${table.changedBy} = 'model') = (${table.authorId} is null)`,
    ),
    check('line_translation_versions_seq_check', sql`${table.seq} >= 1`),
    check('line_translation_versions_source_revision_check', sql`${table.sourceRevision} >= 1`),
    check('line_translation_versions_facts_version_check', sql`${table.factsVersion} >= 0`),
    unique('line_translation_versions_line_id_language_seq_unique').on(
      table.lineId,
      table.language,
      table.seq,
    ),
    foreignKey({
      name: 'line_translation_versions_line_fk',
      columns: [table.projectId, table.lineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
    foreignKey({
      name: 'line_translation_versions_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);
