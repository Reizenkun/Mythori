import { activeJobStatus, attemptStatus, jobStatus } from '@mythori/shared/schemas/jobs.ts';
import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import { runState } from '@mythori/shared/schemas/runs.ts';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './accounts.ts';
import { oneOf, timestamptz, word } from './columns.ts';
import { projects } from './project/projects.ts';

export const runs = pgTable(
  'runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id'),
    state: word('state', runState.options).notNull(),
    scope: jsonb('scope'),
    startedBy: uuid('started_by')
      .notNull()
      .references(() => users.id),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    endedAt: timestamptz('ended_at'),
    report: jsonb('report'),
  },
  (table) => [
    check('runs_state_check', oneOf(table.state, runState.options)),
    unique('runs_workspace_id_id_unique').on(table.workspaceId, table.id),
    // No cascade, here and for a job: a project with runs or jobs is refused deletion, so none of
    // them goes without a word.
    foreignKey({
      name: 'runs_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
  ],
);

export const jobs = pgTable(
  'jobs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id'),
    runId: bigint('run_id', { mode: 'number' }),
    kind: text('kind').notNull(),
    scope: text('scope').notNull(),
    priority: integer('priority').notNull().default(100),
    status: word('status', jobStatus.options).notNull(),
    // No reference: the attempt refers to its job, and a reference back would be a circle.
    attemptId: uuid('attempt_id'),
    leaseUntil: timestamptz('lease_until'),
    attempts: integer('attempts').notNull().default(0),
    // How many times in a row the job's worker died while it ran, counted at each return of it.
    workerDeaths: integer('worker_deaths').notNull().default(0),
    errorClass: text('error_class'),
    closedReason: text('closed_reason'),
    basis: jsonb('basis'),
    checkpoint: jsonb('checkpoint'),
    parentId: bigint('parent_id', { mode: 'number' }).references((): AnyPgColumn => jobs.id),
    runAgain: boolean('run_again').notNull().default(false),
    // The basis given when another run was asked for while the job ran, kept for that run.
    runAgainBasis: jsonb('run_again_basis'),
    costUsd: numeric('cost_usd', { mode: 'number' }).notNull().default(0),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    finishedAt: timestamptz('finished_at'),
  },
  (table) => [
    check('jobs_status_check', oneOf(table.status, jobStatus.options)),
    // In the claim's own order: led by the status, the index could not give the order by priority
    // across both statuses, and every claim sorted the whole active set. Measured with 50,000
    // queued jobs: 6.26 ms a claim led by the status, 0.54 ms in this order.
    index('jobs_claim')
      .on(table.priority, table.id)
      .where(oneOf(table.status, activeJobStatus.options)),
    // The active jobs whose worker has died at least once, by workspace: few at any time, so a
    // look among them reads none of the other waiting jobs.
    index('jobs_worker_deaths')
      .on(table.workspaceId, table.id)
      .where(sql`${table.workerDeaths} > 0 and ${oneOf(table.status, activeJobStatus.options)}`),
    // One standing job per scope, every status but superseded, an empty project counted as a
    // value: the index is NULLS NOT DISTINCT. drizzle's index builder has no such word, so the
    // migration that made the index has it written in by hand. A migration that makes this index
    // again must write it in too.
    uniqueIndex('jobs_standing_scope')
      .on(table.workspaceId, table.projectId, table.kind, table.scope)
      .where(sql`${table.status} <> 'superseded'`),
    // Measured: deleting 20,000 jobs took 2.6 s without it, 0.14 s with it.
    index('jobs_parent').on(table.parentId).where(sql`${table.parentId} is not null`),
    foreignKey({
      name: 'jobs_run_fk',
      columns: [table.workspaceId, table.runId],
      foreignColumns: [runs.workspaceId, runs.id],
    }),
    foreignKey({
      name: 'jobs_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
  ],
);

export const jobAttempts = pgTable(
  'job_attempts',
  {
    attemptId: uuid('attempt_id').primaryKey(),
    jobId: bigint('job_id', { mode: 'number' })
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    worker: text('worker').notNull(),
    status: word('status', attemptStatus.options).notNull(),
    errorClass: text('error_class'),
    // No reference to the service: the log outlives a deleted service.
    serviceId: uuid('service_id'),
    modelId: text('model_id'),
    // Empty until the attempt has recorded what it spent.
    inputTokens: integer('input_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: numeric('cost_usd', { mode: 'number' }),
    calls: integer('calls'),
    unreadable: integer('unreadable'),
    repaired: integer('repaired'),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    endedAt: timestamptz('ended_at'),
  },
  (table) => [
    check('job_attempts_status_check', oneOf(table.status, attemptStatus.options)),
    // Measured: deleting jobs took 2.2 s without it, 41 ms with it.
    index('job_attempts_job').on(table.jobId),
  ],
);

export const modelCalls = pgTable(
  'model_calls',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => jobAttempts.attemptId, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    field: word('field', modelField.options).notNull(),
    // No reference to the service: the log outlives a deleted service.
    serviceId: uuid('service_id').notNull(),
    modelId: text('model_id').notNull(),
    outcome: text('outcome').notNull(),
    repaired: boolean('repaired').notNull().default(false),
    // A call's row is written once, when the call has ended, so its counts are always known.
    inputTokens: integer('input_tokens').notNull().default(0),
    cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    ms: integer('ms').notNull(),
    costUsd: numeric('cost_usd', { mode: 'number' }).notNull().default(0),
    response: text('response'),
    errorDetail: text('error_detail'),
    // The count of saves of the field's settings the call read; null in a row from before the
    // column.
    generation: integer('generation'),
    // When the call was recorded, so that use can be counted over time.
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('model_calls_field_check', oneOf(table.field, modelField.options)),
    uniqueIndex('model_calls_attempt_seq').on(table.attemptId, table.seq),
  ],
);
