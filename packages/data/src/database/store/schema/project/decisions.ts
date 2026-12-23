import {
  decisionQuestion,
  decisionState,
  LANGUAGE_QUESTIONS,
} from '@mythori/shared/schemas/project/decisions.ts';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../accounts.ts';
import { oneOf, timestamptz, word } from '../columns.ts';
import { facts } from './facts.ts';
import { lines, scenes, speakers } from './lines.ts';
import { projectLanguages, projects } from './projects.ts';

type ClosingColumn = 'question' | 'state' | 'closedAt' | 'settledVersion' | 'closedBy';

/** What a decision tells of its closing: each state has what belongs to it, and no other has it. */
function closingChecks(table: Record<ClosingColumn, AnyPgColumn>) {
  return [
    check('decisions_state_check', oneOf(table.state, decisionState.options)),
    check(
      'decisions_closed_at_check',
      sql`(${table.state} = 'open') = (${table.closedAt} is null)`,
    ),
    check('decisions_settled_version_check', sql`${table.settledVersion} >= 1`),
    check(
      'decisions_settled_version_state_check',
      sql`${table.settledVersion} is null or ${table.state} = 'settled'`,
    ),
    check(
      'decisions_closed_by_check',
      sql`(${table.state} = 'kept') = (${table.closedBy} is not null)`,
    ),
    // Two things of one name may be translated differently; to any other question «it is right as it
    // is» is no answer.
    check(
      'decisions_kept_check',
      sql`${table.state} <> 'kept' or ${table.question} = 'term_translations'`,
    ),
  ];
}

/**
 * The questions to a human about the facts: what they lack, or where two of them disagree. The
 * answer is a change of the facts, and the row tells how the question was closed. No row is deleted
 * but with its project.
 */
export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    question: word('question', decisionQuestion.options).notNull(),
    // What is asked about: one of the three, which one the question tells.
    factId: uuid('fact_id'),
    sceneId: uuid('scene_id'),
    speakerId: uuid('speaker_id'),
    // Empty for a question about the original, which is one for every language.
    language: text('language'),
    // The one of the three that is set, for the indexes: they would take empty ones for different.
    subjectId: uuid('subject_id')
      .notNull()
      .generatedAlwaysAs(
        (): SQL => sql`coalesce(${decisions.factId}, ${decisions.sceneId}, ${decisions.speakerId})`,
      ),
    state: word('state', decisionState.options).notNull().default('open'),
    openedAt: timestamptz('opened_at').notNull().defaultNow(),
    closedAt: timestamptz('closed_at'),
    // The version of the change it was settled with. A change settles all that the facts answer by
    // then, one that a fact made earlier answered too: code that makes a fact beside open decisions
    // has to settle them itself. Empty when a check found it settled.
    settledVersion: integer('settled_version'),
    // The human who answered that the facts are right as they are.
    closedBy: uuid('closed_by').references(() => users.id),
  },
  (table) => [
    check('decisions_question_check', oneOf(table.question, decisionQuestion.options)),
    check(
      'decisions_subject_check',
      sql`num_nonnulls(${table.factId}, ${table.sceneId}, ${table.speakerId}) = 1`,
    ),
    // With the check above, every other question is about a fact.
    check(
      'decisions_speaker_check',
      sql`(${table.question} = 'speaker_card') = (${table.speakerId} is not null)`,
    ),
    check(
      'decisions_scene_check',
      sql`(${table.question} = 'scene_narrator') = (${table.sceneId} is not null)`,
    ),
    check(
      'decisions_language_check',
      sql`(${oneOf(table.question, LANGUAGE_QUESTIONS)}) = (${table.language} is not null)`,
    ),
    ...closingChecks(table),
    unique('decisions_project_id_id_unique').on(table.projectId, table.id),
    // A question about one fact, scene or speaker stands once, open or kept; those settled before are
    // its history. Two indexes: one over the language alone would take two empty languages for
    // different ones. The question about a word that several terms share is not held by these: its key
    // comes with the code that asks it, and until then no code writes a row of it.
    uniqueIndex('decisions_standing_original')
      .on(table.projectId, table.question, table.subjectId)
      .where(sql`${table.language} is null and ${table.state} <> 'settled'`),
    uniqueIndex('decisions_standing_language')
      .on(table.projectId, table.question, table.subjectId, table.language)
      .where(sql`${table.language} is not null and ${table.state} <> 'settled'`),
    index('decisions_project_state_question').on(table.projectId, table.state, table.question),
    // Deletes nothing with it: a fact that a decision was asked about is not deleted under it.
    foreignKey({
      name: 'decisions_fact_fk',
      columns: [table.projectId, table.factId],
      foreignColumns: [facts.projectId, facts.id],
    }),
    foreignKey({
      name: 'decisions_scene_fk',
      columns: [table.projectId, table.sceneId],
      foreignColumns: [scenes.projectId, scenes.id],
    }),
    foreignKey({
      name: 'decisions_speaker_fk',
      columns: [table.projectId, table.speakerId],
      foreignColumns: [speakers.projectId, speakers.id],
    }),
    foreignKey({
      name: 'decisions_language_fk',
      columns: [table.projectId, table.language],
      foreignColumns: [projectLanguages.projectId, projectLanguages.language],
    }),
  ],
);

/** The lines a decision is about: those that say or name what it asks of. */
export const decisionLines = pgTable(
  'decision_lines',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    decisionId: uuid('decision_id').notNull(),
    lineId: uuid('line_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.decisionId, table.lineId] }),
    index('decision_lines_project_line').on(table.projectId, table.lineId),
    foreignKey({
      name: 'decision_lines_decision_fk',
      columns: [table.projectId, table.decisionId],
      foreignColumns: [decisions.projectId, decisions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'decision_lines_line_fk',
      columns: [table.projectId, table.lineId],
      foreignColumns: [lines.projectId, lines.id],
    }),
  ],
);
