import { projectKind } from '@mythori/shared/schemas/project/projects.ts';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from '../accounts.ts';
import { oneOf, timestamptz, word } from '../columns.ts';
import { scenes } from './lines.ts';

/** The parts a project is imported in, each with a row of its own. */
const IMPORT_PARTS = ['lines', 'facts'] as const;

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    kind: word('kind', projectKind.options).notNull(),
    sourceLanguage: text('source_language').notNull(),
    // The language the facts' notes are written in, whatever languages the project has.
    notesLanguage: text('notes_language').notNull(),
    // Empty when no version is the current one. The database also takes that beside versions that
    // exist, so it is for whoever writes one to set it.
    currentSourceVersionId: uuid('current_source_version_id'),
    // The scene the game begins with; empty when it is not known.
    entrySceneId: uuid('entry_scene_id'),
    // What an imported project is found again by; empty for one that was not imported.
    importMark: text('import_mark'),
    // Raised by one with every write of the project's facts; 0 while it has never had any.
    factsVersion: integer('facts_version').notNull().default(0),
    // The version of the facts the last check of them read, and when. Empty while none has.
    factsCheckedVersion: integer('facts_checked_version'),
    factsCheckedAt: timestamptz('facts_checked_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('projects_kind_check', oneOf(table.kind, projectKind.options)),
    check('projects_facts_version_check', sql`${table.factsVersion} >= 0`),
    check('projects_facts_checked_version_check', sql`${table.factsCheckedVersion} >= 0`),
    unique('projects_workspace_id_id_unique').on(table.workspaceId, table.id),
    // Two imports of one thing at once make one project; projects with no mark do not meet here.
    unique('projects_workspace_id_import_mark_unique').on(table.workspaceId, table.importMark),
    // The pair, so that a project's current version is one of its own.
    foreignKey({
      name: 'projects_current_source_version_fk',
      columns: [table.id, table.currentSourceVersionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
    foreignKey({
      name: 'projects_entry_scene_fk',
      columns: [table.id, table.entrySceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    addedAt: timestamptz('added_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.userId] })],
);

/** The languages a project is translated into. */
export const projectLanguages = pgTable(
  'project_languages',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    language: text('language').notNull(),
    addedBy: uuid('added_by')
      .notNull()
      .references(() => users.id),
    addedAt: timestamptz('added_at').notNull().defaultNow(),
    // Empty while the translation into the language has not begun.
    startedAt: timestamptz('started_at'),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.language] })],
);

export const sourceVersions = pgTable(
  'source_versions',
  {
    id: uuid('id').primaryKey(),
    // The annotation breaks a circle of types: a project names its current version.
    projectId: uuid('project_id')
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    // Empty for a version nobody named: its number is all it is called by.
    name: text('name'),
    writtenBy: uuid('written_by')
      .notNull()
      .references(() => users.id),
    writtenAt: timestamptz('written_at').notNull().defaultNow(),
    // When the version's files were listed. Empty: no snapshot was taken, and nothing is known of
    // its files. Set, with no file rows: the folder was empty.
    snapshotTakenAt: timestamptz('snapshot_taken_at'),
  },
  (table) => [
    check('source_versions_number_check', sql`${table.number} >= 1`),
    unique('source_versions_project_id_id_unique').on(table.projectId, table.id),
    unique('source_versions_project_id_number_unique').on(table.projectId, table.number),
  ],
);

export const sourceVersionFiles = pgTable(
  'source_version_files',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id').notNull(),
    path: text('path').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    hash: text('hash').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.versionId, table.path] }),
    check('source_version_files_path_check', sql`${table.path} <> ''`),
    check('source_version_files_size_check', sql`${table.size} >= 0`),
    foreignKey({
      name: 'source_version_files_version_fk',
      columns: [table.projectId, table.versionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
  ],
);

export const projectImportParts = pgTable(
  'project_import_parts',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    part: word('part', IMPORT_PARTS).notNull(),
    format: integer('format').notNull(),
    digest: text('digest').notNull(),
    // For the facts, the digest of the lines they were read with, which tells whether the lines
    // have changed since. Empty for the lines.
    baseDigest: text('base_digest'),
    counts: jsonb('counts').notNull(),
    importedAt: timestamptz('imported_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.part] }),
    check('project_import_parts_part_check', oneOf(table.part, IMPORT_PARTS)),
    check('project_import_parts_format_check', sql`${table.format} >= 1`),
    check(
      'project_import_parts_base_digest_check',
      sql`(${table.part} = 'facts') = (${table.baseDigest} is not null)`,
    ),
  ],
);
