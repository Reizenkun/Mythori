import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import {
  serviceKind,
  serviceStatus,
  structuredMode,
} from '@mythori/shared/schemas/model-services.ts';
import type { ModelChoiceParams } from '@mythori/shared/types/model-choices.ts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { workspaces } from './accounts.ts';
import { oneOf, timestamptz, word } from './columns.ts';

export const modelServices = pgTable(
  'model_services',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    kind: word('kind', serviceKind.options).notNull(),
    baseUrl: text('base_url'),
    keyCipher: text('key_cipher'),
    keyHint: text('key_hint'),
    headers: jsonb('headers').$type<Record<string, string>>().notNull().default({}),
    structuredMode: word('structured_mode', structuredMode.options),
    enabled: boolean('enabled').notNull().default(true),
    status: word('status', serviceStatus.options).notNull().default('unchecked'),
    statusDetail: text('status_detail'),
    checkedAt: timestamptz('checked_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('model_services_kind_check', oneOf(table.kind, serviceKind.options)),
    check(
      'model_services_structured_mode_check',
      oneOf(table.structuredMode, structuredMode.options),
    ),
    check('model_services_status_check', oneOf(table.status, serviceStatus.options)),
    unique('model_services_workspace_id_id_unique').on(table.workspaceId, table.id),
  ],
);

export const modelServiceModels = pgTable(
  'model_service_models',
  {
    serviceId: uuid('service_id')
      .notNull()
      .references(() => modelServices.id, { onDelete: 'cascade' }),
    modelId: text('model_id').notNull(),
    info: jsonb('info').notNull(),
    listVersion: integer('list_version').notNull(),
    fetchedAt: timestamptz('fetched_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.serviceId, table.modelId] })],
);

export const modelChoices = pgTable(
  'model_choices',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    field: word('field', modelField.options).notNull(),
    serviceId: uuid('service_id'),
    modelId: text('model_id'),
    params: jsonb('params').$type<ModelChoiceParams>().notNull().default({}),
    // How often the field's settings were saved: its choice, or the address, key or answer mode of
    // the service it names. A hold is of the settings of one count.
    generation: integer('generation').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.field] }),
    check('model_choices_field_check', oneOf(table.field, modelField.options)),
    // No cascade: a chosen service is refused deletion until the choice is cleared, so a choice
    // never empties without a word. A choice can name only a service of its own workspace.
    foreignKey({
      name: 'model_choices_service_fk',
      columns: [table.workspaceId, table.serviceId],
      foreignColumns: [modelServices.workspaceId, modelServices.id],
    }),
  ],
);

export const roleHolds = pgTable(
  'role_holds',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    field: word('field', modelField.options).notNull(),
    reason: text('reason').notNull(),
    detail: text('detail'),
    since: timestamptz('since').notNull().defaultNow(),
    retryAt: timestamptz('retry_at'),
    // The jobs whose calls failed while the hold stands. No reference to the jobs: an id of a job
    // that is closed or gone leaves nothing out of a claim.
    failedJobIds: bigint('failed_job_ids', { mode: 'number' })
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.field] }),
    check('role_holds_field_check', oneOf(table.field, modelField.options)),
  ],
);
