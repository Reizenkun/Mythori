import {
  factKind,
  gender,
  narratorPerson,
  termKind,
} from '@mythori/shared/schemas/project/facts.ts';
import { lineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { FormGender } from '@mythori/shared/types/project/facts.ts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { isJson, oneOf, word } from '../columns.ts';
import { scenes } from './lines.ts';
import { projectLanguages, projects } from './projects.ts';

// The game's facts: the characters, the terms, the forms of address and the narrators a translation
// keeps to. What the original says of a fact stands once, in the table of its kind. What a language
// of the translation says of it stands in a row of that language, so one language never changes
// another.

const characterKind = factKind.extract(['character']);
const termFactKind = factKind.extract(['term']);
const addressKind = factKind.extract(['address']);
const narratorKind = factKind.extract(['narrator']);

/**
 * The names of the row's fields that a human set or had set by his word, an emptied one among
 * them: an empty field he chose is told by this alone from one nobody has filled.
 */
function humanFields() {
  return jsonb('human_fields').$type<string[]>().notNull().default([]);
}

/** Every fact of a project, whatever its kind: the row the others hang on. */
export const facts = pgTable(
  'facts',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: word('kind', factKind.options).notNull(),
  },
  (table) => [
    check('facts_kind_check', oneOf(table.kind, factKind.options)),
    unique('facts_project_id_id_unique').on(table.projectId, table.id),
    // For the table of each kind, whose rows name their fact together with its kind.
    unique('facts_project_id_id_kind_unique').on(table.projectId, table.id, table.kind),
  ],
);

/** The characters' cards. The card's speaker is the one whose designation is its name. */
export const characters = pgTable(
  'characters',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: word('kind', characterKind.options).notNull().default('character'),
    // As the original writes it.
    sourceName: text('source_name').notNull(),
    // Other names of the character in the original.
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    // Empty while nobody has said it.
    gender: word('gender', gender.options),
    // Different people of one name stand behind the card, as behind a voice from a crowd.
    isRole: boolean('is_role').notNull().default(false),
    description: text('description'),
    humanFields: humanFields(),
  },
  (table) => [
    check('characters_kind_check', oneOf(table.kind, characterKind.options)),
    check('characters_aliases_check', isJson(table.aliases, 'array')),
    check('characters_gender_check', oneOf(table.gender, gender.options)),
    check('characters_role_check', sql`not ${table.isRole} or ${table.gender} is null`),
    check('characters_human_fields_check', isJson(table.humanFields, 'array')),
    unique('characters_project_id_id_unique').on(table.projectId, table.id),
    unique('characters_project_id_source_name_unique').on(table.projectId, table.sourceName),
    foreignKey({
      name: 'characters_fact_fk',
      columns: [table.projectId, table.id, table.kind],
      foreignColumns: [facts.projectId, facts.id, facts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * The terms. Two may have one source. The source stands in no index: it may be longer than a row
 * of an index takes.
 */
export const terms = pgTable(
  'terms',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: word('kind', termFactKind.options).notNull().default('term'),
    // As the original writes it.
    source: text('source').notNull(),
    // What it names; empty while nobody has said it.
    termKind: word('term_kind', termKind.options),
    humanFields: humanFields(),
  },
  (table) => [
    check('terms_kind_check', oneOf(table.kind, termFactKind.options)),
    check('terms_term_kind_check', oneOf(table.termKind, termKind.options)),
    check('terms_human_fields_check', isJson(table.humanFields, 'array')),
    unique('terms_project_id_id_unique').on(table.projectId, table.id),
    foreignKey({
      name: 'terms_fact_fk',
      columns: [table.projectId, table.id, table.kind],
      foreignColumns: [facts.projectId, facts.id, facts.kind],
    }).onDelete('cascade'),
  ],
);

/**
 * Whom a term is said of: a character in the whole game, or in a stretch of its scenes. A stretch
 * goes from the first scene to the last in the project's order of scenes, both included.
 */
export const termBearers = pgTable(
  'term_bearers',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    termId: uuid('term_id').notNull(),
    characterId: uuid('character_id').notNull(),
    // Both empty for the whole game.
    firstSceneId: uuid('first_scene_id'),
    lastSceneId: uuid('last_scene_id'),
  },
  (table) => [
    check(
      'term_bearers_stretch_check',
      sql`num_nonnulls(${table.firstSceneId}, ${table.lastSceneId}) in (0, 2)`,
    ),
    // Two indexes: one over the scenes alone would take two empty stretches for different ones.
    uniqueIndex('term_bearers_whole_game')
      .on(table.termId, table.characterId)
      .where(sql`${table.firstSceneId} is null`),
    uniqueIndex('term_bearers_stretch')
      .on(table.termId, table.characterId, table.firstSceneId, table.lastSceneId)
      .where(sql`${table.firstSceneId} is not null`),
    index('term_bearers_project_term').on(table.projectId, table.termId),
    foreignKey({
      name: 'term_bearers_term_fk',
      columns: [table.projectId, table.termId],
      foreignColumns: [terms.projectId, terms.id],
    }).onDelete('cascade'),
    // Deletes nothing with it: a card a term is said of is not deleted under it.
    foreignKey({
      name: 'term_bearers_character_fk',
      columns: [table.projectId, table.characterId],
      foreignColumns: [characters.projectId, characters.id],
    }),
    foreignKey({
      name: 'term_bearers_first_scene_fk',
      columns: [table.projectId, table.firstSceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    foreignKey({
      name: 'term_bearers_last_scene_fk',
      columns: [table.projectId, table.lastSceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
  ],
);

/**
 * The voices whose form of address is kept, one row for each: a character, or a kind of lines that
 * nobody speaks.
 */
export const addresses = pgTable(
  'addresses',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: word('kind', addressKind.options).notNull().default('address'),
    // The card of the character who speaks; empty for a kind of lines.
    speakerId: uuid('speaker_id'),
    lineKind: word('line_kind', lineKind.options),
  },
  (table) => [
    check('addresses_kind_check', oneOf(table.kind, addressKind.options)),
    check('addresses_line_kind_check', oneOf(table.lineKind, lineKind.options)),
    check('addresses_voice_check', sql`num_nonnulls(${table.speakerId}, ${table.lineKind}) = 1`),
    unique('addresses_project_id_id_unique').on(table.projectId, table.id),
    uniqueIndex('addresses_project_speaker')
      .on(table.projectId, table.speakerId)
      .where(sql`${table.speakerId} is not null`),
    uniqueIndex('addresses_project_line_kind')
      .on(table.projectId, table.lineKind)
      .where(sql`${table.lineKind} is not null`),
    foreignKey({
      name: 'addresses_fact_fk',
      columns: [table.projectId, table.id, table.kind],
      foreignColumns: [facts.projectId, facts.id, facts.kind],
    }).onDelete('cascade'),
    // Deletes nothing with it: a card a form of address names is not deleted under it.
    foreignKey({
      name: 'addresses_speaker_fk',
      columns: [table.projectId, table.speakerId],
      foreignColumns: [characters.projectId, characters.id],
    }),
  ],
);

/**
 * The narrator of a scene: one row for a scene somebody has said something of. Its person may be
 * empty: a human who took his word back leaves the row, with his mark.
 */
export const sceneNarrators = pgTable(
  'scene_narrators',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: word('kind', narratorKind.options).notNull().default('narrator'),
    sceneId: uuid('scene_id').notNull(),
    // Empty while nobody has said it.
    person: word('person', narratorPerson.options),
    // The card of the one who says «I»; empty too when he is none of the characters.
    characterId: uuid('character_id'),
    humanFields: humanFields(),
  },
  (table) => [
    check('scene_narrators_kind_check', oneOf(table.kind, narratorKind.options)),
    check('scene_narrators_person_check', oneOf(table.person, narratorPerson.options)),
    // Not by `=`: with an empty person it would give neither true nor false, and the check passes
    // whatever is not false.
    check(
      'scene_narrators_character_check',
      sql`${table.characterId} is null or ${table.person} is not distinct from 'first'`,
    ),
    check('scene_narrators_human_fields_check', isJson(table.humanFields, 'array')),
    unique('scene_narrators_project_id_id_unique').on(table.projectId, table.id),
    unique('scene_narrators_project_id_scene_id_unique').on(table.projectId, table.sceneId),
    foreignKey({
      name: 'scene_narrators_fact_fk',
      columns: [table.projectId, table.id, table.kind],
      foreignColumns: [facts.projectId, facts.id, facts.kind],
    }).onDelete('cascade'),
    foreignKey({
      name: 'scene_narrators_scene_fk',
      columns: [table.projectId, table.sceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    // Deletes nothing with it: the card of a narrator is not deleted under it.
    foreignKey({
      name: 'scene_narrators_character_fk',
      columns: [table.projectId, table.characterId],
      foreignColumns: [characters.projectId, characters.id],
    }),
  ],
);

/** What a language of the translation says of a character. */
export const characterTranslations = pgTable(
  'character_translations',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    characterId: uuid('character_id').notNull(),
    language: text('language').notNull(),
    name: text('name'),
    // How the character's manner of speech is given in the language.
    manner: text('manner'),
    note: text('note'),
    humanFields: humanFields(),
  },
  (table) => [
    primaryKey({ columns: [table.characterId, table.language] }),
    check('character_translations_human_fields_check', isJson(table.humanFields, 'array')),
    foreignKey({
      name: 'character_translations_character_fk',
      columns: [table.projectId, table.characterId],
      foreignColumns: [characters.projectId, characters.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'character_translations_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);

/** What a language of the translation says of a term. */
export const termTranslations = pgTable(
  'term_translations',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    termId: uuid('term_id').notNull(),
    language: text('language').notNull(),
    // Empty when no translation is agreed: the row then holds the note and the forbidden ones.
    target: text('target'),
    // The translations by the gender of the one the term is said of; the target stands for the rest.
    forms: jsonb('forms').$type<Partial<Record<FormGender, string>>>().notNull().default({}),
    // The translations of the term that must not be used.
    forbidden: jsonb('forbidden').$type<string[]>().notNull().default([]),
    note: text('note'),
    humanFields: humanFields(),
  },
  (table) => [
    primaryKey({ columns: [table.termId, table.language] }),
    check('term_translations_forms_check', isJson(table.forms, 'object')),
    check('term_translations_forbidden_check', isJson(table.forbidden, 'array')),
    check('term_translations_human_fields_check', isJson(table.humanFields, 'array')),
    foreignKey({
      name: 'term_translations_term_fk',
      columns: [table.projectId, table.termId],
      foreignColumns: [terms.projectId, terms.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'term_translations_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);

/** The form of address of a voice in a language of the translation. */
export const addressTranslations = pgTable(
  'address_translations',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    addressId: uuid('address_id').notNull(),
    language: text('language').notNull(),
    // Empty with a human's mark on it: he said that the voice keeps no fixed form.
    form: text('form'),
    // The words the form was taken from.
    quote: text('quote'),
    humanFields: humanFields(),
  },
  (table) => [
    primaryKey({ columns: [table.addressId, table.language] }),
    check('address_translations_human_fields_check', isJson(table.humanFields, 'array')),
    foreignKey({
      name: 'address_translations_address_fk',
      columns: [table.projectId, table.addressId],
      foreignColumns: [addresses.projectId, addresses.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'address_translations_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);
