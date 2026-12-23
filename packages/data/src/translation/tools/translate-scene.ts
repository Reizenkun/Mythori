import { TRANSLATE_SCENE_KIND } from '@mythori/shared/contract/projects-api.ts';
import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import {
  translationChunkOutput,
  translationChunkShape,
} from '@mythori/shared/schemas/translation.ts';
import type { LineIssueCode } from '@mythori/shared/types/project/projects-api.ts';
import { languageName } from '@mythori/shared/writing/index.ts';
import { z } from 'zod';
import type { Database } from '../../database/index.ts';
import { reasonOf } from '../../errors/index.ts';
import { readFacts } from '../../facts/index.ts';
import type { TranslationWritten } from '../../line-write/index.ts';
import { writeTranslationIn } from '../../line-write/index.ts';
import { readScene, readSceneLines } from '../../lines/index.ts';
import type { AttemptCalls, RoleCallResult } from '../../model-calls/index.ts';
import { ANSWER_CLASSES } from '../../model-calls/index.ts';
import type { ErrorClass } from '../../model-layer/index.ts';
import { linesRead } from '../../model-layer/index.ts';
import { readProject } from '../../projects/index.ts';
import { readPromptNames } from '../../prompt-names/index.ts';
import type { Job, JobContext, JobKind, JobOutcome } from '../../queue/index.ts';
import type {
  MissedReason,
  SceneJobTools,
  SceneProgress,
  UnwrittenReason,
} from '../types/scene-job.ts';
import type {
  AskedLine,
  LineSpan,
  PromptFacts,
  SceneRequest,
  TranslatedItem,
} from '../types/translation.ts';
import { answeredLines } from './answered-lines.ts';
import { promptFacts } from './prompt-facts.ts';
import { checkpointOf, NO_PROGRESS, progressAfter, progressOf } from './scene-progress.ts';
import {
  CHUNK_LINES,
  FOLLOWING_LINES,
  PART_LINES,
  PREVIOUS_LINES,
  sceneRequest,
} from './scene-request.ts';
import { translatorSystemPrompt, translatorUserPrompt } from './translator-prompt.ts';

/** The model field that translates. */
const ROLE = 'junior';
/** The class the queue gives an attempt whose work threw. */
const INTERNAL = 'internal';
/**
 * After so many requests in a row the model failed to answer, a failed one is not asked again in
 * parts until it answers one: a scene it refuses whole is paid for once and not five times.
 */
const FAILURES_IN_A_ROW_LIMIT = 5;

/** What the route that asks for the job writes down with it. */
const jobBasis = z.object({ language: z.string() });

const HAND_BACK: JobOutcome = { kind: 'handBack' };
const nothing = async (): Promise<void> => undefined;

/** The scene a job translates, and the language it is translated into. */
interface ScenePlace {
  projectId: string;
  sceneId: string;
  language: string;
}

/** What every chunk of one attempt goes by. */
interface Attempt extends ScenePlace, PromptFacts {
  tools: SceneJobTools;
  context: JobContext;
  calls: AttemptCalls;
  jobId: number;
  workspaceId: string;
  /** How many lines the scene has. */
  lines: number;
  /** The version of the project's facts every line of the attempt is written with. */
  factsVersion: number;
  /** The rules, the same for every request. */
  system: string;
}

/** Where an attempt stands. Only `progress` outlives it: a later one asks whole chunks again. */
interface Standing {
  progress: SceneProgress;
  /** The positions below it are asked for in parts: the model failed to answer them at once. */
  partsUntil: number;
  /** The requests the model failed to answer since it last answered one. */
  failuresInARow: number;
}

/** A request for the lines of a chunk, and the position the job goes on from after it. */
interface Chunk extends SceneRequest {
  until: number;
}

type ChunkEnd = { kind: 'goesOn'; standing: Standing } | { kind: 'ended'; outcome: JobOutcome };

const HANDED_BACK: ChunkEnd = { kind: 'ended', outcome: HAND_BACK };

/** The count a refused line goes to. A reason counts the line as missed too. */
type RefusedCount = 'kept' | 'missed' | UnwrittenReason;

/** The count of a line by what the checks of the write found first in its text. */
const COUNT_OF_ISSUE: Record<LineIssueCode, UnwrittenReason> = {
  'line.source_left': 'sourceLeft',
  'line.request_mark': 'requestMark',
};

/** What became of the lines of an answer: each is counted once. */
interface AnswerCounts {
  written: number;
  kept: number;
  missed: readonly AskedLine[];
}

/** A line whose text the write refused. */
interface RefusedLine {
  line: AskedLine;
  count: RefusedCount;
}

/**
 * The job that translates one scene: chunk by chunk, each written with the job's checkpoint in one
 * transaction, so that a later attempt goes on from the first chunk that is not written.
 */
export function translateSceneKind(tools: SceneJobTools): JobKind {
  return {
    name: TRANSLATE_SCENE_KIND,
    role: ROLE,
    work: async (context) => {
      const calls = tools.calls.ofAttempt(context.claimed);
      try {
        const outcome = await translateScene(tools, context, calls);
        return { ...outcome, usage: calls.usage() };
      } catch (error) {
        // Caught here, because an attempt whose work throws loses what its calls cost. The reason
        // is told too: the job keeps that of its last attempt alone.
        const reason = reasonOf(error);
        tools.onFault({ message: `the translation of a scene broke off: ${reason}` });
        const usage = calls.usage();
        return context.signal.aborted
          ? { ...HAND_BACK, usage }
          : { kind: 'failed', errorClass: INTERNAL, reason, usage };
      }
    },
  };
}

async function translateScene(
  tools: SceneJobTools,
  context: JobContext,
  calls: AttemptCalls,
): Promise<JobOutcome> {
  const { job } = context.claimed;
  const { id: jobId, workspaceId } = job;
  const progress = progressOf(job.checkpoint) ?? NO_PROGRESS;
  let standing: Standing = { progress, partsUntil: 0, failuresInARow: 0 };
  const scene = await sceneOf(tools.db, job);
  const attempt: Attempt = { tools, context, calls, jobId, workspaceId, ...scene };
  while (standing.progress.next < attempt.lines) {
    if (context.signal.aborted || context.shouldHandBack()) {
      return HAND_BACK;
    }
    const end = await translateChunk(attempt, standing);
    if (end.kind === 'ended') {
      return end.outcome;
    }
    standing = end.standing;
  }
  // A chunk with nothing to ask for makes no checkpoint of its own.
  const isKept = await context.checkpoint(checkpointOf(standing.progress), nothing);
  return isKept ? { kind: 'done', write: nothing } : HAND_BACK;
}

/** What the attempt reads once, before its first chunk. */
async function sceneOf(
  db: Database,
  { workspaceId, projectId, scope: sceneId, basis }: Job,
): Promise<ScenePlace & PromptFacts & Pick<Attempt, 'lines' | 'factsVersion' | 'system'>> {
  const { language } = jobBasis.parse(basis);
  if (projectId === null) {
    throw new Error('the job names no project');
  }
  const project = await readProject(db, workspaceId, projectId);
  const scene = await readScene(db, projectId, sceneId);
  if (project === null || scene === null) {
    throw new Error('the scene is no longer in the project');
  }
  const facts = await readFacts(db, projectId, language);
  const { version: factsVersion } = facts;
  // A project that never had a fact is translated by the names it was imported with.
  const told =
    factsVersion > 0
      ? promptFacts(facts)
      : { names: await readPromptNames(db, projectId, language), unspoken: {} };
  const system = translatorSystemPrompt({
    sourceLang: languageName(project.sourceLanguage),
    targetLang: languageName(language),
    sourceTag: project.sourceLanguage,
    targetTag: language,
    styleGuide: '',
  });
  return { projectId, sceneId, language, lines: scene.lines, factsVersion, ...told, system };
}

/**
 * Asks for the lines from where the job stands and writes the answer. A chunk the model failed to
 * answer is left where it is, to be asked for in parts, or its lines are passed over as missed.
 */
async function translateChunk(attempt: Attempt, standing: Standing): Promise<ChunkEnd> {
  const { context, calls, system } = attempt;
  const { progress } = standing;
  const chunk = await chunkOf(attempt, spanOf(standing));
  if (chunk.prompt === null) {
    const { until: next, kept } = chunk;
    const passed = progressAfter(progress, { next, written: 0, kept, missed: [] });
    return { kind: 'goesOn', standing: { ...standing, progress: passed } };
  }
  const result = await calls.call({
    field: ROLE,
    system,
    user: translatorUserPrompt(chunk.prompt),
    schema: translationChunkOutput,
    shown: translationChunkShape,
    signal: context.signal,
    readLines: linesRead,
  });
  const asked: Standing = { ...standing, progress: afterRequest(progress, result) };
  if (result.kind === 'failed') {
    const { classified, reason } = result;
    const { errorClass } = classified;
    const missedReason = missedReasonOf(errorClass);
    return missedReason === null
      ? { kind: 'ended', outcome: { kind: 'failed', errorClass, reason } }
      : await afterFailure(attempt, asked, chunk, missedReason);
  }
  if (result.kind !== 'ok' || context.signal.aborted) {
    return HANDED_BACK;
  }
  const written = await writeChunk(attempt, asked.progress, chunk, result.data.items);
  return written === null
    ? HANDED_BACK
    : { kind: 'goesOn', standing: { ...standing, progress: written, failuresInARow: 0 } };
}

/** The progress with the request counted, when it went without the model's reasoning setting. */
function afterRequest(progress: SceneProgress, result: RoleCallResult<unknown>): SceneProgress {
  const isTold = result.kind === 'ok' || result.kind === 'failed';
  return isTold && result.leftOut?.includes('reasoning')
    ? { ...progress, reasoningLeftOut: progress.reasoningLeftOut + 1 }
    : progress;
}

/** The lines of the next request: a whole chunk, or a part of one the model failed to answer. */
function spanOf({ progress: { next }, partsUntil }: Standing): LineSpan {
  const until = next < partsUntil ? Math.min(next + PART_LINES, partsUntil) : next + CHUNK_LINES;
  return { from: next, until };
}

/**
 * How the lines of a request are counted that the model failed to answer; null for a failure of
 * the service, which says nothing of the lines.
 */
function missedReasonOf(errorClass: ErrorClass): MissedReason | null {
  if (!ANSWER_CLASSES.includes(errorClass)) {
    return null;
  }
  switch (errorClass) {
    case 'refusal':
      return 'refused';
    case 'truncated':
      return 'cutOff';
    default:
      return 'unreadable';
  }
}

/**
 * Where the job goes on after a request the model failed to answer: one line may be what it fails
 * at, so the others are asked for again in parts. A part that fails as well is missed whole.
 */
async function afterFailure(
  { context }: Attempt,
  standing: Standing,
  { asked, kept, until }: Chunk,
  reason: MissedReason,
): Promise<ChunkEnd> {
  if (context.signal.aborted) {
    return HANDED_BACK;
  }
  const { progress, failuresInARow } = standing;
  const failed = { ...standing, failuresInARow: failuresInARow + 1 };
  if (asked.length > PART_LINES && failuresInARow < FAILURES_IN_A_ROW_LIMIT) {
    return { kind: 'goesOn', standing: { ...failed, partsUntil: until } };
  }
  const passed = progressAfter(progress, { next: until, written: 0, kept, missed: asked, reason });
  const isKept = await context.checkpoint(checkpointOf(passed), nothing);
  return isKept ? { kind: 'goesOn', standing: { ...failed, progress: passed } } : HANDED_BACK;
}

async function chunkOf(attempt: Attempt, span: LineSpan): Promise<Chunk> {
  const { tools, projectId, sceneId, language, names, unspoken } = attempt;
  const rows = await readSceneLines(tools.db, {
    projectId,
    sceneId,
    language,
    from: span.from - PREVIOUS_LINES,
    to: span.until + FOLLOWING_LINES,
  });
  const lines = rows.map((row) => ({ ...row, isClosed: row.notTranslatedReason !== null }));
  return { ...sceneRequest(lines, span, names, unspoken), until: span.until };
}

/**
 * Writes the texts of the answer with the job's checkpoint, and tells the pages. Gives where the
 * job stands after it; null when the attempt no longer owns the job.
 */
async function writeChunk(
  attempt: Attempt,
  progress: SceneProgress,
  { asked, kept, until: next }: Chunk,
  items: readonly TranslatedItem[],
): Promise<SceneProgress | null> {
  const { context, calls, jobId, projectId, language, factsVersion } = attempt;
  const { texts, missed } = answeredLines(asked, items);
  const planned: AnswerCounts = { written: texts.length, kept, missed };
  const { modelId = null } = calls.usage();
  const source = { changedBy: 'model', modelId, jobId, factsVersion } as const;
  let reached = progressAfter(progress, { next, ...planned });
  // The counts go in with the texts, once the write has told which of them it refused: a stop
  // between the two would leave a line counted as written that is not.
  const isWritten = await context.checkpoint(checkpointOf(reached), async (transaction) => {
    const refused: RefusedLine[] = [];
    for (const { line, text } of texts) {
      const { lineId, expected } = line;
      const write = { projectId, lineId, language, text, expected, source };
      const end = await writeTranslationIn(transaction, write);
      if (end.kind === 'refused') {
        refused.push({ line, count: refusedCountOf(end) });
      }
    }
    reached = progressAfter(progress, { next, ...countsWithout(refused, planned) });
    return checkpointOf(reached);
  });
  if (!isWritten) {
    return null;
  }
  tellChanged(attempt);
  return reached;
}

/** The counts of an answer with the refused lines taken out of the written ones. */
function countsWithout(refused: readonly RefusedLine[], { written, kept, missed }: AnswerCounts) {
  const lost = refused.filter(({ count }) => count !== 'kept').map(({ line }) => line);
  const linesOf = (reason: UnwrittenReason) =>
    refused.filter(({ count }) => count === reason).length;
  const unwritten: Record<UnwrittenReason, number> = {
    outdated: linesOf('outdated'),
    sourceLeft: linesOf('sourceLeft'),
    requestMark: linesOf('requestMark'),
  };
  return {
    written: written - refused.length,
    kept: kept + refused.length - lost.length,
    missed: [...missed, ...lost],
    unwritten,
  };
}

function refusedCountOf(refusal: Extract<TranslationWritten, { kind: 'refused' }>): RefusedCount {
  switch (refusal.reason) {
    case 'human_line':
      // A human changed the line while the model worked: his text stands.
      return 'kept';
    case 'text_refused':
      return 'missed';
    case 'not_found':
    case 'language_not_in_project':
    case 'removed':
    case 'closed_for_translation':
    case 'original_changed':
    case 'stale':
      return 'outdated';
    case 'checks_refused': {
      const [first] = refusal.issues;
      return first === undefined ? 'missed' : COUNT_OF_ISSUE[first.code];
    }
    default:
      return refusal satisfies never;
  }
}

/** Tells the pages that show the scene. The texts are saved by now: a failure here undoes nothing. */
function tellChanged(attempt: Attempt): void {
  const { tools, workspaceId, projectId, sceneId, language } = attempt;
  const payload = { projectId, sceneId, language };
  try {
    tools.hub.transient({ workspaceId, channel: LINES_CHANNEL, type: 'lines.changed', payload });
  } catch (error) {
    const reason = reasonOf(error);
    tools.onFault({
      message: `lines of a scene were written, but not every page was told: ${reason}`,
    });
  }
}
