import type { DatabaseSync } from 'node:sqlite';
import type {
  EarlierCounts,
  EarlierNotCarried,
  EarlierProject,
  EarlierRows,
} from '../types/earlier.ts';
import { readGuarded } from './guarded-file.ts';

const PROJECT_COLUMNS =
  'id, name, source_lang as sourceLang, target_lang as targetLang, created_at as createdAt';

const PROJECTS = `select ${PROJECT_COLUMNS} from app_projects order by created_at, id`;

const PROJECT = `select ${PROJECT_COLUMNS} from app_projects where id = :project`;

const ADAPTER = `
  select v.manifest as manifest
  from app_projects p
  join app_adapter_versions v on v.project_id = p.id and v.hash = p.active_adapter
  where p.id = :project`;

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
    can_blank as canBlank, max_bytes as maxBytes, translation, phase, stale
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

const COUNTS = `
  select
    (select count(*) from app_scenes where project_id = :project) as scenes,
    (select count(*) from app_scene_edges where project_id = :project) as edges,
    (select count(distinct speaker_id) from app_lines where project_id = :project) as speakers,
    (select count(*) from app_lines where project_id = :project) as lines,
    (select count(*) from app_lines
      where project_id = :project and phase = 'skipped') as skippedLines,
    (select count(translation) from app_lines where project_id = :project) as translations,
    (select count(*) from ${REVISIONS_OF_PROJECT}) as versions`;

const NOT_CARRIED = `
  select
    (select count(*) from app_jobs where project_id = :project) as jobs,
    (select count(*) from app_suggestions
      where project_id = :project and status <> 'accepted') as proposals,
    (select count(*) from app_run_events where channel = 'project:' || :project) as runEvents,
    (select count(*) from app_step_profiles where scope in ('global', :project)) as stepSettings,
    (select count(insert_text) from app_lines where project_id = :project) as builtLines,
    (select count(route) from app_scenes where project_id = :project) as sceneRoutes,
    (select count(*) from app_translation_memory where project_id = :project) as memoryEntries`;

const QUERIES = [
  PROJECTS,
  PROJECT,
  ADAPTER,
  SCENES,
  EDGES,
  LINES,
  REVISIONS,
  JOBS,
  ATTEMPTS,
  COUNTS,
  NOT_CARRIED,
];

/**
 * Why the queries of this file cannot be asked of the copy, or null when each of them can: a
 * table or a column that is missing, or a file that is no database. SQLite's own words, which
 * name tables and columns and never a value.
 */
export function formatProblem(copyPath: string): string | null {
  try {
    readGuarded(copyPath, (database) => {
      for (const query of QUERIES) {
        database.prepare(query);
      }
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Every project of the file, the oldest first. */
export function listProjects(copyPath: string): EarlierProject[] {
  return readGuarded(
    copyPath,
    (database) => database.prepare(PROJECTS).all() as unknown as EarlierProject[],
  );
}

/** One project with its scenes, lines and history. */
export function readRows(copyPath: string, projectId: string): EarlierRows {
  return readGuarded(copyPath, (database) => {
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
    };
  });
}

/** What the file holds of one project, in numbers; all of them 0 when it does not hold it. */
export function countRows(copyPath: string, projectId: string): EarlierCounts {
  return readGuarded(copyPath, (database) => {
    // A select of counts alone always gives its one row.
    const counts = one<Omit<EarlierCounts, 'notCarried'>>(database, COUNTS, projectId);
    const notCarried = one<EarlierNotCarried>(database, NOT_CARRIED, projectId);
    return { ...counts, notCarried } as EarlierCounts;
  });
}

// The columns of a row are those its query names, so a row is given its type here unchecked.
function all<T>(database: DatabaseSync, query: string, projectId: string): T[] {
  return database.prepare(query).all({ project: projectId }) as unknown as T[];
}

function one<T>(database: DatabaseSync, query: string, projectId: string): T | undefined {
  return database.prepare(query).get({ project: projectId }) as unknown as T | undefined;
}
