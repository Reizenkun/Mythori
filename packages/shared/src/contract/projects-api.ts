import { z } from 'zod';
import { jobIdentity } from '../schemas/events.ts';
import { jobStatus } from '../schemas/jobs.ts';
import { languageTag } from '../schemas/project/languages.ts';
import { lineKind } from '../schemas/project/normalized.ts';
import { changedBy, translationText } from '../schemas/project/projects.ts';
import { runState } from '../schemas/runs.ts';

// What the pages of a project and the data module agree on: the projects, a project's scenes, a
// scene's lines, a human's edit of a line and the translation of a scene by the program.

/** GET: the projects of the workspace. */
export const PROJECTS_PATH = '/api/projects';
/** GET: the scenes of a project. */
export const SCENES_PATH = `${PROJECTS_PATH}/:projectId/scenes` as const;
/** GET: a window of a scene's lines. */
export const SCENE_LINES_PATH = `${SCENES_PATH}/:sceneId/lines` as const;
/** POST: translates the scene. GET: the job that does it. */
export const SCENE_TRANSLATION_PATH = `${SCENES_PATH}/:sceneId/translation` as const;
/**
 * POST: cancels the scene's job that waits or runs. The answer is the scene's job as it stands
 * after that: one that was already over stays as it ended.
 */
export const SCENE_TRANSLATION_CANCEL_PATH = `${SCENE_TRANSLATION_PATH}/cancel` as const;
/** PUT: a human's edit of a line's translation. */
export const LINE_TRANSLATION_PATH =
  `${PROJECTS_PATH}/:projectId/lines/:lineId/translation` as const;

/** 404: the workspace has no such project. */
export const PROJECT_NOT_FOUND = 'project.not_found';
/** 404: the project has no such scene. */
export const SCENE_NOT_FOUND = 'scene.not_found';
/** 404: the project has no such line. */
export const LINE_NOT_FOUND = 'line.not_found';
/** 409: the translation is not the one the edit was made from. */
export const LINE_CHANGED = 'line.changed';
/** 409: the original is not the one the edit was made from. */
export const LINE_ORIGINAL_CHANGED = 'line.original_changed';
/** 409: the line is closed for translation. */
export const LINE_CLOSED = 'line.closed';
/** 422: the checks of the write do not take the text; the answer says what they found. */
export const LINE_REFUSED = 'line.refused';
/** 409: another write held the line for longer than the edit waits. */
export const LINE_BUSY = 'line.busy';
/** 409: a job that translates the scene is in the queue or at work. */
export const TRANSLATION_IN_PROGRESS = 'translation.in_progress';

/** The kind of the job that translates one scene; the job's scope is the scene's id. */
export const TRANSLATE_SCENE_KIND = 'translate-scene';

/** The widest window of lines one request reads: `to - from`, in positions. */
export const LINES_WINDOW_MAX = 500;

/** The most characters of a text a check names, by code points. */
export const LINE_ISSUE_FOUND_LIMIT = 60;

/** The most line numbers a scene's job lists of those it did not write. */
export const MISSED_AT_LIMIT = 20;

// The largest number an integer column of PostgreSQL holds: a query with a larger one fails.
const POSITION_MAX = 2_147_483_647;

const count = z.number().int().nonnegative();

export const projectParams = z.object({ projectId: z.uuid() });
export const sceneParams = projectParams.extend({ sceneId: z.uuid() });
export const lineParams = projectParams.extend({ lineId: z.uuid() });

/** A language left out is the first the project is translated into; the answer names it. */
export const scenesQuery = z.object({ language: languageTag.optional() });

/** A place in a list, as a query names it. */
export const queriedPosition = z.coerce.number().int().nonnegative().max(POSITION_MAX);

/**
 * The lines from the position `from` up to `to`, which is not read itself. A window past the
 * scene's end reads no lines.
 */
export const linesQuery = scenesQuery
  .extend({ from: queriedPosition, to: queriedPosition })
  .refine(({ from, to }) => to > from && to - from <= LINES_WINDOW_MAX, {
    path: ['to'],
    error: `A window of lines ends after it begins and is at most ${LINES_WINDOW_MAX} wide.`,
  });

export const projectSummary = z.object({
  id: z.string(),
  name: z.string(),
  sourceLanguage: z.string(),
  /** In the project's order: the first is the one a request without a language means. */
  targetLanguages: z.array(z.string()),
});

export const projectsAnswer = z.object({ projects: z.array(projectSummary) });

export const sceneHead = z.object({
  id: z.string(),
  key: z.string(),
  /** Null when the scene has no name of its own: `key` names it. */
  title: z.string().nullable(),
  /** How many lines the scene has: their positions run from 0 without a gap. */
  lines: count,
});

/** A scene with its lines counted in one language. */
export const sceneRow = sceneHead.extend({
  /** The lines that have a translated text. */
  translated: count,
  /** The lines a human changed last, or the program on his word: a new translation keeps them. */
  notByModel: count,
});

export const scenesAnswer = z.object({
  project: projectSummary,
  language: z.string(),
  scenes: z.array(sceneRow),
});

/** The translation a line has now. */
export const translationView = z.object({
  /** Null for a translation that was cleared. */
  text: z.string().nullable(),
  /** The number of its version: an edit names the one it was made from. */
  seq: z.number().int().positive(),
  lastChangedBy: changedBy,
});

export const lineView = z.object({
  id: z.string(),
  /** Its place in the scene, from 0. */
  position: count,
  kind: lineKind,
  /** The speaker's name as the player sees it, else as the files name him; null for none. */
  speaker: z.string().nullable(),
  source: z.string(),
  /** The number of the original's version: an edit names the one it was made from. */
  sourceRevision: z.number().int().positive(),
  /** Whether the line is closed for translation. */
  isClosed: z.boolean(),
  /** Null for a line that never had one. */
  translation: translationView.nullable(),
});

export const linesAnswer = z.object({
  scene: sceneHead,
  language: z.string(),
  /** By position. */
  lines: z.array(lineView),
});

/**
 * What a write of a translation is refused for:
 * - `line.source_left`: a letter of the original's own script;
 * - `line.request_mark`: a mark of the request to the model, where a line of the text starts.
 */
export const lineIssueCode = z.enum(['line.source_left', 'line.request_mark']);

export const lineIssue = z.object({
  code: lineIssueCode,
  /** The piece of the text the check names, its beginning when it is long. */
  found: z
    .string()
    .max(LINE_ISSUE_FOUND_LIMIT * 2)
    .refine((found) => [...found].length <= LINE_ISSUE_FOUND_LIMIT),
});

/** `error.checks` of the answer LINE_REFUSED. */
export const lineRefusedChecks = z.array(lineIssue).min(1).max(8);

export const lineEdit = z.object({
  language: languageTag,
  text: translationText,
  /** The `seq` of the translation the human saw; null when the line had none. */
  expectedSeq: z.number().int().positive().nullable(),
  /** The `sourceRevision` of the original he saw. */
  sourceRevision: z.number().int().positive(),
  /** The checks he saw refuse the text and saves it against; none when left out. */
  keptAgainst: z.array(lineIssueCode).max(8).optional(),
});

export const lineEditAnswer = z.object({ translation: translationView });

export const translateInput = z.object({ language: languageTag });

const jobId = jobIdentity.shape.id;

/** The scene's job is in the queue; the state of the run says whether anything takes it now. */
export const translateAnswer = z.object({ jobId, runState });

/** How far a scene's job came, as it last wrote it down. */
export const sceneProgress = z.object({
  /**
   * The position the job goes on from: every line before it was gone through. It can lie past the
   * scene's last line.
   */
  next: count,
  written: count,
  /** Left as they were: a human changed them last, or the program on his word. */
  kept: count,
  /**
   * Asked for and not written. The six counts after it are parts of it: three by the failure of the
   * whole request, three by what the write found; of the rest the model gave no text the program
   * can keep.
   */
  missed: count,
  /** Asked for in a request the model refused. */
  refused: count,
  /** Asked for in a request whose answer was cut off. */
  cutOff: count,
  /** Asked for in a request whose answer could not be read. */
  unreadable: count,
  /** Changed or closed while the model worked: no longer what the request was made from. */
  outdated: count,
  /** Given a text with letters of the original's own script. */
  sourceLeft: count,
  /** Given a text with a mark of the request. */
  requestMark: count,
  /** Requests that went without the model's reasoning setting: its service turned the setting down. */
  reasoningLeftOut: count,
  /** The numbers of the first missed lines as a page shows them, counted from 1. */
  missedAt: z.array(z.number().int().positive()).max(MISSED_AT_LIMIT),
});

export const sceneJob = z.object({
  id: jobId,
  status: jobStatus,
  /**
   * Why its last try failed, in a word of the program: a job back in the queue after a failure has
   * one too. Null when that try did not fail.
   */
  errorClass: z.string().nullable(),
  /** Why it was closed, in words; null while it is not, or when nothing was told. */
  reason: z.string().nullable(),
  /** Null until the job has gone through its first lines. */
  progress: sceneProgress.nullable(),
});

/** The job that translates the scene; null when its translation was never asked for. */
export const sceneTranslationAnswer = z.object({ job: sceneJob.nullable() });
