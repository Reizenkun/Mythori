import { barrier, lineKind, sceneEdge } from '@mythori/shared/schemas/project/normalized.ts';
import {
  edgeAnswer,
  edgeOrigin,
  placeOrigin,
  speakerState,
  utteranceOrigin,
} from '@mythori/shared/schemas/project/projects.ts';
import type { PlaceRules } from '@mythori/shared/types/projects.ts';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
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
import { oneOf, word } from '../columns.ts';
import { projects, sourceVersions } from './projects.ts';

const edgeKind = sceneEdge.shape.kind;
const edgeConfidence = sceneEdge.shape.confidence;

// A row names another row of its project by the pair of the project and the row, so that nothing
// of one project can hang on another.

/** The places where the game shows text, each with the engine's rules for it. */
export const outputPlaces = pgTable(
  'output_places',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    origin: word('origin', placeOrigin.options).notNull(),
    rules: jsonb('rules').$type<PlaceRules>().notNull().default({}),
    // The window as the adapter describes it; empty for a place no window describes.
    window: jsonb('window'),
  },
  (table) => [
    check('output_places_origin_check', oneOf(table.origin, placeOrigin.options)),
    unique('output_places_project_id_id_unique').on(table.projectId, table.id),
    unique('output_places_project_id_name_unique').on(table.projectId, table.name),
  ],
);

export const scenes = pgTable(
  'scenes',
  {
    id: uuid('id').primaryKey(),
    // The annotation breaks a circle of types: a project names its entry scene.
    projectId: uuid('project_id')
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    file: text('file'),
    // The scene's own name, from the game.
    title: text('title'),
    // The name it was given in the project.
    givenTitle: text('given_title'),
    position: integer('position').notNull(),
    // Why nothing is known to lead to the scene.
    noPathReason: text('no_path_reason'),
  },
  (table) => [
    check('scenes_position_check', sql`${table.position} >= 0`),
    unique('scenes_project_id_id_unique').on(table.projectId, table.id),
    unique('scenes_project_id_key_unique').on(table.projectId, table.key),
    index('scenes_project_position').on(table.projectId, table.position, table.id),
  ],
);

/** Who speaks, as the files name them. */
export const speakers = pgTable(
  'speakers',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    designation: text('designation').notNull(),
  },
  (table) => [
    unique('speakers_project_id_id_unique').on(table.projectId, table.id),
    unique('speakers_project_id_designation_unique').on(table.projectId, table.designation),
  ],
);

export const lines = pgTable(
  'lines',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Empty only when the project's files have no scenes.
    sceneId: uuid('scene_id'),
    // Two lines may share one: a removed line keeps its own, so the id settles their order.
    position: integer('position').notNull(),
    key: text('key'),
    file: text('file'),
    locator: text('locator').notNull(),
    kind: word('kind', lineKind.options).notNull(),
    outputPlaceId: uuid('output_place_id'),
    speakerState: word('speaker_state', speakerState.options).notNull(),
    speakerId: uuid('speaker_id'),
    // The name shown to the player when it differs from the speaker's designation.
    speakerDisplay: text('speaker_display'),
    source: text('source').notNull(),
    sourceRevision: integer('source_revision').notNull().default(1),
    tokens: jsonb('tokens').$type<string[]>().notNull().default([]),
    voice: text('voice'),
    label: text('label'),
    commandSignature: text('command_signature').notNull().default(''),
    canJoinNext: boolean('can_join_next').notNull(),
    barrierAfter: word('barrier_after', barrier.options),
    canBlank: boolean('can_blank').notNull(),
    maxBytes: integer('max_bytes'),
    utteranceId: uuid('utterance_id'),
    utterancePart: integer('utterance_part'),
    utteranceOrigin: word('utterance_origin', utteranceOrigin.options),
    // Empty for a line that is translated.
    notTranslatedReason: text('not_translated_reason'),
    appearedInVersionId: uuid('appeared_in_version_id').notNull(),
    sourceChangedInVersionId: uuid('source_changed_in_version_id').notNull(),
    removedInVersionId: uuid('removed_in_version_id'),
  },
  (table) => [
    check('lines_kind_check', oneOf(table.kind, lineKind.options)),
    check('lines_speaker_state_check', oneOf(table.speakerState, speakerState.options)),
    check(
      'lines_speaker_check',
      sql`(${table.speakerState} = 'named') = (${table.speakerId} is not null)`,
    ),
    check('lines_barrier_after_check', oneOf(table.barrierAfter, barrier.options)),
    check('lines_utterance_origin_check', oneOf(table.utteranceOrigin, utteranceOrigin.options)),
    // A line stands in an utterance whole or not at all.
    check(
      'lines_utterance_check',
      sql`num_nonnulls(${table.utteranceId}, ${table.utterancePart}, ${table.utteranceOrigin}) in (0, 3)`,
    ),
    check('lines_position_check', sql`${table.position} >= 0`),
    check('lines_source_revision_check', sql`${table.sourceRevision} >= 1`),
    check('lines_max_bytes_check', sql`${table.maxBytes} >= 1`),
    check('lines_utterance_part_check', sql`${table.utterancePart} >= 0`),
    unique('lines_project_id_id_unique').on(table.projectId, table.id),
    unique('lines_utterance_part_unique').on(
      table.projectId,
      table.utteranceId,
      table.utterancePart,
    ),
    uniqueIndex('lines_project_key')
      .on(table.projectId, table.key)
      .where(sql`${table.key} is not null`),
    index('lines_project_scene_position').on(
      table.projectId,
      table.sceneId,
      table.position,
      table.id,
    ),
    index('lines_project_speaker').on(table.projectId, table.speakerId),
    foreignKey({
      name: 'lines_scene_fk',
      columns: [table.projectId, table.sceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    foreignKey({
      name: 'lines_output_place_fk',
      columns: [table.projectId, table.outputPlaceId],
      foreignColumns: [outputPlaces.projectId, outputPlaces.id],
    }),
    foreignKey({
      name: 'lines_speaker_fk',
      columns: [table.projectId, table.speakerId],
      foreignColumns: [speakers.projectId, speakers.id],
    }),
    foreignKey({
      name: 'lines_appeared_in_version_fk',
      columns: [table.projectId, table.appearedInVersionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
    foreignKey({
      name: 'lines_source_changed_in_version_fk',
      columns: [table.projectId, table.sourceChangedInVersionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
    foreignKey({
      name: 'lines_removed_in_version_fk',
      columns: [table.projectId, table.removedInVersionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
  ],
);

/**
 * What is said of the steps between two scenes, and by whom. An adapter's row is its finding, and no
 * answer ever changes it. A human's row is his answer about the pair of scenes, whether the adapter
 * has a row for that pair or not.
 */
export const sceneEdges = pgTable(
  'scene_edges',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    fromSceneId: uuid('from_scene_id').notNull(),
    toSceneId: uuid('to_scene_id').notNull(),
    kind: word('kind', edgeKind.options).notNull(),
    origin: word('origin', edgeOrigin.options).notNull(),
    confidence: word('confidence', edgeConfidence.options),
    answer: word('answer', edgeAnswer.options),
    viaLineId: uuid('via_line_id'),
    // What the step depends on; empty for one the game always takes.
    condition: text('condition'),
  },
  (table) => [
    check('scene_edges_kind_check', oneOf(table.kind, edgeKind.options)),
    check('scene_edges_origin_check', oneOf(table.origin, edgeOrigin.options)),
    check('scene_edges_confidence_check', oneOf(table.confidence, edgeConfidence.options)),
    check('scene_edges_answer_check', oneOf(table.answer, edgeAnswer.options)),
    // An adapter's row has a confidence and no answer, a human's an answer and no confidence.
    check(
      'scene_edges_origin_word_check',
      sql`(${table.origin} = 'adapter') = (${table.confidence} is not null) and (${table.origin} = 'human') = (${table.answer} is not null)`,
    ),
    // One answer about two scenes; the adapter may find several steps between them.
    uniqueIndex('scene_edges_human_pair')
      .on(table.projectId, table.fromSceneId, table.toSceneId)
      .where(sql`${table.origin} = 'human'`),
    index('scene_edges_project_from').on(table.projectId, table.fromSceneId),
    foreignKey({
      name: 'scene_edges_from_scene_fk',
      columns: [table.projectId, table.fromSceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    foreignKey({
      name: 'scene_edges_to_scene_fk',
      columns: [table.projectId, table.toSceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    foreignKey({
      name: 'scene_edges_via_line_fk',
      columns: [table.projectId, table.viaLineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
  ],
);

/** The originals a line had before the one it has now, which stands in the line alone. */
export const lineSourceHistory = pgTable(
  'line_source_history',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    lineId: uuid('line_id').notNull(),
    revision: integer('revision').notNull(),
    source: text('source').notNull(),
    speakerState: word('speaker_state', speakerState.options).notNull(),
    speakerId: uuid('speaker_id'),
    speakerDisplay: text('speaker_display'),
    replacedInVersionId: uuid('replaced_in_version_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.lineId, table.revision] }),
    check(
      'line_source_history_speaker_state_check',
      oneOf(table.speakerState, speakerState.options),
    ),
    check(
      'line_source_history_speaker_check',
      sql`(${table.speakerState} = 'named') = (${table.speakerId} is not null)`,
    ),
    check('line_source_history_revision_check', sql`${table.revision} >= 1`),
    foreignKey({
      name: 'line_source_history_line_fk',
      columns: [table.projectId, table.lineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
    foreignKey({
      name: 'line_source_history_speaker_fk',
      columns: [table.projectId, table.speakerId],
      foreignColumns: [speakers.projectId, speakers.id],
    }),
    foreignKey({
      name: 'line_source_history_replaced_in_version_fk',
      columns: [table.projectId, table.replacedInVersionId],
      foreignColumns: [sourceVersions.projectId, sourceVersions.id],
    }),
  ],
);
