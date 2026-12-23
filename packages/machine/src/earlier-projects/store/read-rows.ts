import type { DatabaseSync } from 'node:sqlite';
import type {
  EarlierCounts,
  EarlierLastChange,
  EarlierNotCarried,
  EarlierProject,
  EarlierRows,
} from '../types/earlier.ts';

// Of the settings only the entry scene is taken.
const PROJECT_COLUMNS = `
  id, name, source_lang as sourceLang, target_lang as targetLang, created_at as createdAt,
  json_extract(settings, '$.graphEntry') as graphEntry`;

const PROJECTS = `select ${PROJECT_COLUMNS} from app_projects order by created_at, id`;

const PROJECT = `select ${PROJECT_COLUMNS} from app_projects where id = :project`;

const ADAPTER_IN_USE = `
  app_projects p
  join app_adapter_versions v on v.project_id = p.id and v.hash = p.active_adapter`;

const ADAPTER = `select v.manifest as manifest from ${ADAPTER_IN_USE} where p.id = :project`;

const SCENES = `
  select id, key, file, title, generated_title as generatedTitle, ord
  from app_scenes where project_id = :project order by ord, id`;

const EDGES = `
  select id, from_key as fromKey, to_key as toKey, kind, confidence, via_line_uid as viaLineUid,
    condition, source, confirmed
  from app_scene_edges where project_id = :project order by id`;

const LINES = `
  select uid, scene_id as sceneId, ord, locator, kind, speaker_id as speakerId,
    speaker_display as speakerDisplay, voice, label, cmd_sig as cmdSig, source, tokens,
    mergeable_with_next as mergeableWithNext, barrier_after as barrierAfter,
    can_blank as canBlank, max_bytes as maxBytes, translation, phase, review, stale
  from app_lines where project_id = :project order by scene_id, ord, uid`;

const REVISIONS_OF_PROJECT = `
  app_line_revisions r join app_lines l on l.uid = r.line_uid where l.project_id = :project`;

const REVISIONS = `
  select r.id as id, r.line_uid as lineUid, r.text as text, r.origin as origin,
    r.job_id as jobId, r.attempt_id as attemptId, r.reason as reason, r.created_at as createdAt
  from ${REVISIONS_OF_PROJECT} order by r.id`;

const JOBS = `
  select id, basis from app_jobs
  where id in (select r.job_id from ${REVISIONS_OF_PROJECT}) order by id`;

const ATTEMPTS = `
  select attempt_id as attemptId, model from app_job_attempts
  where attempt_id in (select r.attempt_id from ${REVISIONS_OF_PROJECT}) order by attempt_id`;

// A character's id is its name, so a refusal names the row by SQLite's own number of it.
const CHARACTERS = `
  select rowid as rowNumber, id, aliases, name_target as nameTarget, gender, profile,
    locked_fields as lockedFields
  from app_characters where project_id = :project order by id`;

const GLOSSARY = `
  select id, source, target, forbidden, note, locked, kind
  from app_glossary where project_id = :project order by id`;

const ADDRESSES = `
  select speaker, toward, form, origin, quote
  from app_address where project_id = :project order by speaker, toward`;

const COUNTS = `
  select
    (select count(*) from app_scenes where project_id = :project) as scenes,
    (select count(*) from app_scene_edges where project_id = :project) as edges,
    (select count(distinct speaker_id) from app_lines where project_id = :project) as speakers,
    (select count(*) from app_lines where project_id = :project) as lines,
    (select count(*) from app_lines
      where project_id = :project and phase = 'skipped') as skippedLines,
    (select count(translation) from app_lines where project_id = :project) as translations,
    (select count(*) from ${REVISIONS_OF_PROJECT}) as versions,
    (select count(*) from ${ADAPTER_IN_USE}, json_each(v.manifest, '$.windows')
      where p.id = :project) as windows,
    (select count(*) from app_characters where project_id = :project) as characters,
    (select count(*) from app_glossary where project_id = :project) as terms,
    (select count(*) from app_address where project_id = :project) as addressForms,
    (select count(*) from app_address
      where project_id = :project and origin = 'user') as addressFormsByHuman`;

// The newest entry of a line is the one with the largest id: many entries share one time.
const LAST_CHANGE_BY_ORIGIN = `
  select origin, job_id is not null as hasJob, count(*) as lines
  from app_line_revisions
  where id in (select max(r.id) from ${REVISIONS_OF_PROJECT} group by r.line_uid)
  group by origin, hasJob order by origin, hasJob`;

// Rows of these tables may outlive their project, and some settings belong to all projects: the
// id is taken from the project's own row, so a project that is not there has none of them.
const NOT_CARRIED = `
  select
    (select count(*) from app_jobs where project_id = p.id) as jobs,
    (select count(*) from app_suggestions
      where project_id = p.id and status <> 'accepted') as proposals,
    (select count(*) from app_run_events where channel = 'project:' || p.id) as runEvents,
    (select count(*) from app_step_profiles
      where p.id is not null and scope in ('global', p.id)) as stepSettings,
    (select count(insert_text) from app_lines where project_id = p.id) as builtLines,
    (select count(route) from app_scenes where project_id = p.id) as sceneRoutes,
    (select count(*) from app_translation_memory where project_id = p.id) as memoryEntries,
    (select count(*) from app_lines
      where project_id = p.id and phase = 'merged') as mergedLines,
    (select count(*) from app_merge_groups where project_id = p.id) as mergeGroups,
    (select count(*) from app_window_profiles where project_id = p.id) as measuredWindows,
    (select count(*) from app_projects
      where id = p.id and trim(coalesce(json_extract(settings, '$.styleGuide'), ''),
        char(9, 10, 13, 32)) <> '') as styleGuides,
    (select count(*) from app_lines where project_id = p.id
      and exists (select 1 from json_each(stale) where value <> 'source')) as linesOutOfDate,
    (select count(*) from app_lines
      where project_id = p.id and phase = 'needs_attention') as linesNeedingAttention
  from (select (select id from app_projects where id = :project) as id) p`;

/** Every query of this file: a database that can be asked each of them has its tables. */
export const EARLIER_QUERIES: readonly string[] = [
  PROJECTS,
  PROJECT,
  ADAPTER,
  SCENES,
  EDGES,
  LINES,
  REVISIONS,
  JOBS,
  ATTEMPTS,
  CHARACTERS,
  GLOSSARY,
  ADDRESSES,
  COUNTS,
  LAST_CHANGE_BY_ORIGIN,
  NOT_CARRIED,
];

/** Every project of the file, the oldest first. */
export function listProjects(database: DatabaseSync): EarlierProject[] {
  return database.prepare(PROJECTS).all() as unknown as EarlierProject[];
}

/** One project with its scenes, lines, history, names and forms of address. */
export function readRows(database: DatabaseSync, projectId: string): EarlierRows {
  const adapter = one<{ manifest: string }>(database, ADAPTER, projectId);
  return {
    project: one<EarlierProject>(database, PROJECT, projectId) ?? null,
    adapterManifest: adapter?.manifest ?? null,
    scenes: all(database, SCENES, projectId),
    edges: all(database, EDGES, projectId),
    lines: all(database, LINES, projectId),
    revisions: all(database, REVISIONS, projectId),
    jobs: all(database, JOBS, projectId),
    attempts: all(database, ATTEMPTS, projectId),
    characters: all(database, CHARACTERS, projectId),
    glossary: all(database, GLOSSARY, projectId),
    addresses: all(database, ADDRESSES, projectId),
  };
}

/** What the file holds of one project, in numbers; none of anything when it does not hold it. */
export function countRows(database: DatabaseSync, projectId: string): EarlierCounts {
  // A select of counts alone always gives its one row.
  const counts = one<EarlierCounts>(database, COUNTS, projectId) as EarlierCounts;
  const notCarried = one<EarlierNotCarried>(database, NOT_CARRIED, projectId) as EarlierNotCarried;
  const lastChangeByOrigin = all<EarlierLastChange>(database, LAST_CHANGE_BY_ORIGIN, projectId);
  return { ...counts, lastChangeByOrigin, notCarried };
}

// The columns of a row are those its query names, so a row is given its type here unchecked.
function all<T>(database: DatabaseSync, query: string, projectId: string): T[] {
  return database.prepare(query).all({ project: projectId }) as unknown as T[];
}

function one<T>(database: DatabaseSync, query: string, projectId: string): T | undefined {
  return database.prepare(query).get({ project: projectId }) as unknown as T | undefined;
}
