import { DatabaseSync } from 'node:sqlite';

/** Stands in every text of the table of model services: no message of a refusal or an error may hold it. */
export const SERVICE_MARKER = 'marker-of-a-service-key';

/** The table of model services, where their keys are. */
export const SERVICES_TABLE = 'app_providers';

export const FIRST_PROJECT = 'project-one';
export const SECOND_PROJECT = 'project-two';

// The tables as the earlier generation declares them, with every column of theirs.
const SCHEMA = `
  create table app_providers (id text primary key not null, name text not null, kind text not null,
    base_url text, agent_api text, api_key text, headers text,
    max_concurrency integer not null default 4, structured_mode text,
    enabled integer not null default 1, created_at integer not null);
  create table app_step_profiles (scope text not null, step text not null,
    provider_id text references app_providers(id) on delete set null, model_id text,
    params text not null, primary key (scope, step));
  create table app_run_events (id integer primary key autoincrement, channel text not null,
    type text not null, payload text not null, created_at integer not null);
  create table app_jobs (id integer primary key autoincrement, project_id text not null,
    kind text not null, scope text not null, priority integer not null default 100,
    status text not null, current_attempt_id text, lease_until integer,
    attempts integer not null default 0, error_class text, basis text,
    cost_usd real not null default 0, created_at integer not null, finished_at integer,
    run_again integer not null default 0);
  create table app_job_attempts (attempt_id text primary key not null,
    job_id integer not null references app_jobs(id), worker text not null, status text not null,
    error_class text, model text, response_blob text, input_tokens integer,
    cached_input_tokens integer, output_tokens integer, cost_usd real, calls integer,
    unreadable integer, repaired integer, started_at integer not null, ended_at integer);
  create table app_projects (id text primary key not null, name text not null,
    game_path text not null, input_mode text not null default 'game', test_game_path text,
    source_lang text not null default 'ja', target_lang text not null default 'ru',
    budget_usd real, deleted_jobs_usd real not null default 0, settings text not null,
    extraction_state text, active_adapter text, created_at integer not null, language_facts text);
  create table app_adapter_versions (
    project_id text not null references app_projects(id) on delete cascade, hash text not null,
    manifest text not null, checks text, created_at integer not null,
    primary key (project_id, hash));
  create table app_scenes (id text primary key not null,
    project_id text not null references app_projects(id) on delete cascade, key text not null,
    file text, title text, generated_title text, ord integer not null, route text,
    route_reason text, status text not null default 'pending', analysis_blob text,
    context_before text, context_after text, scc_id integer, context_quality text);
  create table app_scene_edges (id integer primary key autoincrement,
    project_id text not null references app_projects(id) on delete cascade,
    from_key text not null, to_key text not null, kind text not null, confidence text not null,
    via_line_uid text, condition text, source text not null,
    confirmed integer not null default 0);
  create table app_lines (uid text primary key not null,
    project_id text not null references app_projects(id) on delete cascade,
    scene_id text not null references app_scenes(id) on delete cascade, ord integer not null,
    locator text not null, kind text not null, speaker_id text, speaker_display text, voice text,
    label text, cmd_sig text not null default '', source text not null,
    source_hash text not null, tokens text not null,
    mergeable_with_next integer not null default 0, barrier_after text,
    can_blank integer not null default 0, max_bytes integer, translation text, insert_text text,
    layout text, phase text not null default 'pending', review text not null default 'none',
    stale text not null, version integer not null default 0, basis_job_id integer,
    flags text not null, updated_at integer not null);
  create table app_line_revisions (id integer primary key autoincrement,
    line_uid text not null references app_lines(uid) on delete cascade, text text not null,
    origin text not null, job_id integer, attempt_id text, reason text,
    created_at integer not null);
  create table app_suggestions (id integer primary key autoincrement,
    project_id text not null references app_projects(id) on delete cascade, target text not null,
    refs text not null, payload text not null, origin text not null, validation text,
    status text not null default 'pending', created_at integer not null);
  create table app_translation_memory (id integer primary key autoincrement,
    project_id text not null, source_hash text not null, source text not null,
    translation text not null, created_at integer not null);
  create table app_merge_groups (id integer primary key autoincrement,
    project_id text not null references app_projects(id) on delete cascade,
    scene_id text not null, head_uid text not null, member_uids text not null, text text,
    pre_merge_snapshot text not null, status text not null default 'active');
  create table app_window_profiles (project_id text not null, window text not null,
    width_px real not null, low_px real not null, high_px real, method text not null,
    evidence text not null, font_key text not null, calibrated_at integer not null,
    primary key (project_id, window));
  create table app_characters (
    project_id text not null references app_projects(id) on delete cascade, id text not null,
    aliases text not null, name_target text, gender text, profile text not null,
    locked_fields text not null, primary key (project_id, id));
  create table app_glossary (id integer primary key autoincrement not null,
    project_id text not null references app_projects(id) on delete cascade,
    source text not null, target text not null, forbidden text not null,
    allow_foreign integer not null default 0, note text, locked integer not null default 0,
    version integer not null default 1, kind text);
  create table app_address (
    project_id text not null references app_projects(id) on delete cascade, speaker text not null,
    toward text not null default '', form text not null, origin text not null, quote text,
    primary key (project_id, speaker, toward));`;

const PROJECT_ROWS = `
  insert into app_projects (id, name, game_path, source_lang, target_lang, settings,
      active_adapter, created_at) values
    ('${SECOND_PROJECT}', 'Second', 'C:/Games/Two', 'en', 'de', '{}', null, 2000),
    ('${FIRST_PROJECT}', 'First', 'C:/Games/One', 'ja', 'ru', '{"graphEntry":"start","styleGuide":"Short."}',
      'adapter-b', 1000);
  insert into app_adapter_versions (project_id, hash, manifest, created_at) values
    ('${FIRST_PROJECT}', 'adapter-a', '{"windows":{"old":{}}}', 1000),
    ('${FIRST_PROJECT}', 'adapter-b', '{"windows":{"talk":{},"menu":{}}}', 1000);
  insert into app_scenes (id, project_id, key, file, title, generated_title, ord, route) values
    ('s2', '${FIRST_PROJECT}', 'end', null, null, 'The door', 1, 'alt'),
    ('s1', '${FIRST_PROJECT}', 'start', 'a.txt', 'Opening', null, 0, null),
    ('s3', '${SECOND_PROJECT}', 'other', null, null, null, 0, 'standard');
  insert into app_scene_edges (project_id, from_key, to_key, kind, confidence, via_line_uid,
      condition, source, confirmed) values
    ('${FIRST_PROJECT}', 'start', 'end', 'jump', 'certain', null, null, 'extractor', 1),
    ('${SECOND_PROJECT}', 'other', 'other', 'jump', 'certain', null, null, 'extractor', 1),
    ('${FIRST_PROJECT}', 'end', 'start', 'choice', 'inferred', 'l3', 'has_key', 'user', 0);`;

const LINE_ROWS = `
  insert into app_lines (uid, project_id, scene_id, ord, locator, kind, source, source_hash,
      tokens, translation, insert_text, phase, review, stale, flags, updated_at) values
    ('l3', '${FIRST_PROJECT}', 's2', 0, 'a:3', 'choice', 'Open it', 'h',
      '[]', null, null, 'skipped', 'none', '[]', '[]', 5000),
    ('l2', '${FIRST_PROJECT}', 's1', 1, 'a:2', 'narration', 'Rain.', 'h',
      '[]', 'Regen.', null, 'qa_done', 'approved', '["source"]', '[]', 5000),
    ('l1', '${FIRST_PROJECT}', 's1', 0, 'a:1', 'dialogue', 'Hello{n}there', 'h',
      '["{n}"]', 'Hallo', 'Hallo', 'translated', 'none', '[]', '[]', 5000),
    ('x1', '${SECOND_PROJECT}', 's3', 0, 'b:1', 'dialogue', 'Yes', 'h',
      '[]', 'Ja', 'Ja', 'translated', 'none', '[]', '[]', 5000);
  update app_lines set speaker_id = 'Bob' where uid = 'x1';
  update app_lines set speaker_id = 'Ann', speaker_display = '???', voice = 'ann_001',
    label = 'intro', cmd_sig = 'face', mergeable_with_next = 1, barrier_after = 'voice',
    can_blank = 1, max_bytes = 40 where uid = 'l1';`;

// The first line has two entries of one time. The newest entry of the second line has an earlier
// time than the one before it, and its job and its attempt are gone.
const HISTORY_ROWS = `
  insert into app_jobs (id, project_id, kind, scope, status, basis, created_at) values
    (7, '${FIRST_PROJECT}', 'translate', 'start', 'done', '{"propose":"length"}', 3000),
    (8, '${FIRST_PROJECT}', 'translate', 'end', 'done', null, 3000),
    (9, '${SECOND_PROJECT}', 'translate', 'other', 'done', null, 3000);
  insert into app_job_attempts (attempt_id, job_id, worker, status, model, started_at) values
    ('try-7', 7, 'w', 'ok', 'model-a', 3000),
    ('try-8', 8, 'w', 'ok', 'model-b', 3000),
    ('try-9', 9, 'w', 'ok', 'model-c', 3000);
  insert into app_line_revisions (id, line_uid, text, origin, job_id, attempt_id, reason,
      created_at) values
    (1, 'l1', 'Hi', 'translator', 7, 'try-7', null, 4000),
    (2, 'x1', 'Ja', 'translator', 9, 'try-9', null, 4000),
    (3, 'l1', 'Hallo', 'user', null, null, 'review: edit', 4000),
    (4, 'l2', 'Rain', 'bulk', null, null, 'replace: a', 3500),
    (5, 'l2', 'Regen.', 'translator', 5, 'try-5', null, 3400);`;

const NOT_CARRIED_ROWS = `
  insert into app_suggestions (project_id, target, refs, payload, origin, status, created_at)
    values
    ('${FIRST_PROJECT}', 'line', '[]', '{}', 'qa', 'pending', 4000),
    ('${FIRST_PROJECT}', 'line', '[]', '{}', 'qa', 'rejected', 4000),
    ('${FIRST_PROJECT}', 'line', '[]', '{}', 'qa', 'accepted', 4000),
    ('${SECOND_PROJECT}', 'line', '[]', '{}', 'qa', 'pending', 4000);
  insert into app_run_events (channel, type, payload, created_at) values
    ('project:${FIRST_PROJECT}', 'log', '{}', 4000),
    ('project:${SECOND_PROJECT}', 'log', '{}', 4000),
    ('app', 'log', '{}', 4000);
  insert into app_step_profiles (scope, step, provider_id, params) values
    ('global', 'translator', 'service', '{}'), ('global', 'qa', null, '{}'),
    ('${FIRST_PROJECT}', 'qa', null, '{}'), ('${SECOND_PROJECT}', 'qa', null, '{}');
  insert into app_translation_memory (project_id, source_hash, source, translation, created_at)
    values
    ('${FIRST_PROJECT}', 'h', 'Yes', 'Ja', 4000), ('${SECOND_PROJECT}', 'h', 'Yes', 'Ja', 4000);
  insert into app_merge_groups (project_id, scene_id, head_uid, member_uids, pre_merge_snapshot,
      status) values
    ('${FIRST_PROJECT}', 's1', 'l1', '[]', '{}', 'dissolved'),
    ('${FIRST_PROJECT}', 's1', 'l1', '[]', '{}', 'active'),
    ('${SECOND_PROJECT}', 's3', 'x1', '[]', '{}', 'active');
  insert into app_window_profiles (project_id, window, width_px, low_px, method, evidence,
      font_key, calibrated_at) values
    ('${FIRST_PROJECT}', 'talk', 600, 590, 'rulers', '{}', 'f', 4000),
    ('${SECOND_PROJECT}', 'talk', 600, 590, 'rulers', '{}', 'f', 4000);`;

// The characters and the forms of address are not written in the order they are read in.
const NAME_ROWS = `
  insert into app_characters (project_id, id, aliases, name_target, gender, profile, locked_fields)
    values
    ('${FIRST_PROJECT}', 'Bea', '[]', null, null, '{}', '[]'),
    ('${SECOND_PROJECT}', 'Bob', '["Bob"]', 'Bobby', 'm', '{}', '[]'),
    ('${FIRST_PROJECT}', 'Ann', '["Ann","???"]', 'Anna', 'f', '{"speechStyle":"Short."}',
      '["speechStyle"]');
  insert into app_glossary (project_id, source, target, forbidden, note, locked, kind) values
    ('${FIRST_PROJECT}', 'lighthouse', 'Leuchtturm', '[]', 'one word', 1, null),
    ('${SECOND_PROJECT}', 'pier', 'Steg', '[]', null, 0, 'place'),
    ('${FIRST_PROJECT}', 'harbour', 'Hafen', '["Port"]', 'where ships are', 0, 'place');
  insert into app_address (project_id, speaker, toward, form, origin, quote) values
    ('${FIRST_PROJECT}', 'kind:choice', '', 'du', 'translation', null),
    ('${FIRST_PROJECT}', 'Ann', 'Bea', 'Sie', 'user', null),
    ('${FIRST_PROJECT}', 'Ann', '', 'du', 'model', 'Hello{n}there'),
    ('${SECOND_PROJECT}', 'Bob', '', 'Sie', 'user', null);`;

const SERVICE_ROW = `
  insert into ${SERVICES_TABLE} (id, name, kind, base_url, agent_api, api_key, headers, created_at)
    values ('service', '${SERVICE_MARKER}', '${SERVICE_MARKER}', '${SERVICE_MARKER}',
      '${SERVICE_MARKER}', '${SERVICE_MARKER}', '${SERVICE_MARKER}', 1000);`;

/** Runs statements on a file with a connection of the test's own, closed before it returns. */
export function changeFile(file: string, statements: string): void {
  const database = new DatabaseSync(file);
  try {
    database.exec(statements);
  } finally {
    database.close();
  }
}

/**
 * Builds a small file of the earlier generation with two invented projects, with the write-ahead
 * journal that program sets unless another is asked for. Closed in order: no journal is left
 * beside it.
 */
export function buildEarlierFile(file: string, journal: 'wal' | 'delete' = 'wal'): void {
  const database = new DatabaseSync(file);
  try {
    database.exec(`pragma journal_mode = ${journal}`);
    // One write to the disk for all of it: a commit for each row takes seconds on a busy one.
    database.exec('begin');
    for (const statements of [SCHEMA, SERVICE_ROW, PROJECT_ROWS, LINE_ROWS, HISTORY_ROWS]) {
      database.exec(statements);
    }
    database.exec(NOT_CARRIED_ROWS);
    database.exec(NAME_ROWS);
    database.exec('commit');
  } finally {
    database.close();
  }
}

/** Puts in the place of the table of scenes a view of that name over the model services. */
export const SERVICES_BEHIND_SCENES = `
  alter table app_scenes rename to app_scenes_before;
  create view app_scenes as select id, 'project-one' as project_id, api_key as key,
    name as file, base_url as title, headers as generated_title, 0 as ord, kind as route
    from ${SERVICES_TABLE};`;
