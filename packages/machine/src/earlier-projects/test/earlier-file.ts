import { DatabaseSync } from 'node:sqlite';

/** Stands in every text of the table of model services: no answer and no message may hold it. */
export const SERVICE_MARKER = 'marker-of-a-service-key';

/** The table of model services, which the reader must never reach. */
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
    translation text not null, created_at integer not null);`;

type Row = Record<string, string | number | null>;

function insert(database: DatabaseSync, table: string, rows: Row[]): void {
  for (const row of rows) {
    const columns = Object.keys(row);
    const places = columns.map(() => '?').join(', ');
    const statement = `insert into ${table} (${columns.join(', ')}) values (${places})`;
    database.prepare(statement).run(...Object.values(row));
  }
}

function insertProjects(database: DatabaseSync): void {
  const base = { game_path: 'C:\\Games\\Invented', settings: '{}' };
  insert(database, 'app_projects', [
    {
      ...base,
      id: SECOND_PROJECT,
      name: 'Second',
      source_lang: 'en',
      target_lang: 'de',
      created_at: 2000,
    },
    { ...base, id: FIRST_PROJECT, name: 'First', active_adapter: 'adapter-b', created_at: 1000 },
  ]);
  const adapters = ['a', 'b'].map((name) => ({
    project_id: FIRST_PROJECT,
    hash: `adapter-${name}`,
    manifest: `{"windows":{"${name}":{}}}`,
    created_at: 1000,
  }));
  insert(database, 'app_adapter_versions', adapters);
}

function insertScenes(database: DatabaseSync): void {
  insert(database, 'app_scenes', [
    {
      id: 's2',
      project_id: FIRST_PROJECT,
      key: 'end',
      generated_title: 'The door',
      ord: 1,
      route: 'alt',
    },
    {
      id: 's1',
      project_id: FIRST_PROJECT,
      key: 'start',
      file: 'a.txt',
      title: 'Opening',
      ord: 0,
    },
    { id: 's3', project_id: SECOND_PROJECT, key: 'other', ord: 0, route: 'standard' },
  ]);
  const edge = { kind: 'jump', confidence: 'certain', source: 'extractor' };
  insert(database, 'app_scene_edges', [
    { ...edge, project_id: FIRST_PROJECT, from_key: 'start', to_key: 'end' },
    { ...edge, project_id: SECOND_PROJECT, from_key: 'other', to_key: 'other' },
    {
      project_id: FIRST_PROJECT,
      from_key: 'end',
      to_key: 'start',
      kind: 'choice',
      confidence: 'inferred',
      via_line_uid: 'l3',
      condition: 'has_key',
      source: 'user',
      confirmed: 1,
    },
  ]);
}

function insertLines(database: DatabaseSync): void {
  const base = { source_hash: 'h', tokens: '[]', stale: '[]', flags: '[]', updated_at: 5000 };
  const first = { ...base, project_id: FIRST_PROJECT };
  insert(database, 'app_lines', [
    {
      ...first,
      uid: 'l3',
      scene_id: 's2',
      ord: 0,
      locator: 'a:3',
      kind: 'choice',
      source: 'Open it',
      phase: 'skipped',
    },
    {
      ...first,
      uid: 'l2',
      scene_id: 's1',
      ord: 1,
      locator: 'a:2',
      kind: 'narration',
      source: 'Rain.',
      translation: 'Regen.',
      stale: '["source"]',
      phase: 'qa_done',
    },
    {
      ...first,
      uid: 'l1',
      scene_id: 's1',
      ord: 0,
      locator: 'a:1',
      kind: 'dialogue',
      speaker_id: 'Ann',
      speaker_display: '???',
      voice: 'ann_001',
      label: 'intro',
      cmd_sig: 'face',
      source: 'Hello{n}there',
      tokens: '["{n}"]',
      mergeable_with_next: 1,
      barrier_after: 'wait',
      can_blank: 1,
      max_bytes: 40,
      translation: 'Hallo',
      insert_text: 'Hallo',
      phase: 'translated',
    },
    {
      ...base,
      project_id: SECOND_PROJECT,
      uid: 'x1',
      scene_id: 's3',
      ord: 0,
      locator: 'b:1',
      kind: 'dialogue',
      speaker_id: 'Bob',
      source: 'Yes',
      translation: 'Ja',
      insert_text: 'Ja',
    },
  ]);
}

function insertHistory(database: DatabaseSync): void {
  const job = { kind: 'translate', status: 'done', created_at: 3000 };
  insert(database, 'app_jobs', [
    { ...job, id: 7, project_id: FIRST_PROJECT, scope: 'start', basis: '{"propose":"length"}' },
    { ...job, id: 8, project_id: FIRST_PROJECT, scope: 'end' },
    { ...job, id: 9, project_id: SECOND_PROJECT, scope: 'other' },
  ]);
  const attempt = { worker: 'w', status: 'ok', started_at: 3000 };
  insert(database, 'app_job_attempts', [
    { ...attempt, attempt_id: 'try-7', job_id: 7, model: 'model-a' },
    { ...attempt, attempt_id: 'try-8', job_id: 8, model: 'model-b' },
    { ...attempt, attempt_id: 'try-9', job_id: 9, model: 'model-c' },
  ]);
  // Two entries of one time, and an entry whose job and attempt are gone.
  insert(database, 'app_line_revisions', [
    {
      line_uid: 'l1',
      text: 'Hi',
      origin: 'translator',
      job_id: 7,
      attempt_id: 'try-7',
      created_at: 4000,
    },
    {
      line_uid: 'x1',
      text: 'Ja',
      origin: 'translator',
      job_id: 9,
      attempt_id: 'try-9',
      created_at: 4000,
    },
    { line_uid: 'l1', text: 'Hallo', origin: 'user', reason: 'review: edit', created_at: 4000 },
    {
      line_uid: 'l2',
      text: 'Regen.',
      origin: 'translator',
      job_id: 5,
      attempt_id: 'try-5',
      created_at: 3500,
    },
  ]);
}

function insertNotCarried(database: DatabaseSync): void {
  const proposal = { target: 'line', refs: '[]', payload: '{}', origin: 'qa', created_at: 4000 };
  insert(database, 'app_suggestions', [
    { ...proposal, project_id: FIRST_PROJECT, status: 'pending' },
    { ...proposal, project_id: FIRST_PROJECT, status: 'rejected' },
    { ...proposal, project_id: FIRST_PROJECT, status: 'accepted' },
    { ...proposal, project_id: SECOND_PROJECT, status: 'pending' },
  ]);
  const event = { type: 'log', payload: '{}', created_at: 4000 };
  insert(database, 'app_run_events', [
    { ...event, channel: `project:${FIRST_PROJECT}` },
    { ...event, channel: `project:${SECOND_PROJECT}` },
    { ...event, channel: 'app' },
  ]);
  insert(database, 'app_step_profiles', [
    { scope: 'global', step: 'translator', provider_id: 'service', params: '{}' },
    { scope: 'global', step: 'qa', params: '{}' },
    { scope: FIRST_PROJECT, step: 'qa', params: '{}' },
    { scope: SECOND_PROJECT, step: 'qa', params: '{}' },
  ]);
  const memory = { source_hash: 'h', source: 'Yes', translation: 'Ja', created_at: 4000 };
  insert(database, 'app_translation_memory', [
    { ...memory, project_id: FIRST_PROJECT },
    { ...memory, project_id: SECOND_PROJECT },
  ]);
}

function insertService(database: DatabaseSync): void {
  insert(database, SERVICES_TABLE, [
    {
      id: 'service',
      name: SERVICE_MARKER,
      kind: SERVICE_MARKER,
      base_url: SERVICE_MARKER,
      agent_api: SERVICE_MARKER,
      api_key: SERVICE_MARKER,
      headers: SERVICE_MARKER,
      created_at: 1000,
    },
  ]);
}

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
 * Builds a small file of the earlier generation with two invented projects, in the write-ahead
 * mode that program sets. Closed in order: no journal is left beside it.
 */
export function buildEarlierFile(file: string): void {
  const database = new DatabaseSync(file);
  try {
    database.exec('pragma journal_mode = wal');
    // One write to the disk for all of it: a commit for each row takes seconds on a busy one.
    database.exec('begin');
    database.exec(SCHEMA);
    insertService(database);
    insertProjects(database);
    insertScenes(database);
    insertLines(database);
    insertHistory(database);
    insertNotCarried(database);
    database.exec('commit');
  } finally {
    database.close();
  }
}

/** Puts in the place of the table of scenes a view of that name over the model services. */
export function hideServicesBehindScenes(file: string): void {
  changeFile(
    file,
    `alter table app_scenes rename to app_scenes_before;
     create view app_scenes as select id, 'project-one' as project_id, api_key as key,
       name as file, base_url as title, headers as generated_title, 0 as ord, kind as route
       from ${SERVICES_TABLE};`,
  );
}
