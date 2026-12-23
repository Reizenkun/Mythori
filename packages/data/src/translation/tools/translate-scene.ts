import { TRANSLATE_SCENE_KIND } from '@mythori/shared/contract/projects-api.ts';
import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import {
  translationChunkOutput,
  translationChunkShape,
} from '@mythori/shared/schemas/translation.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { languageName } from '@mythori/shared/writing/index.ts';
import { z } from 'zod';
import type { Database } from '../../database/index.ts';
import { reasonOf } from '../../errors/index.ts';
import type { TranslationRefusal } from '../../line-write/index.ts';
import { writeTranslationIn } from '../../line-write/index.ts';
import { readScene, readSceneLines } from '../../lines/index.ts';
import type { AttemptCalls } from '../../model-calls/index.ts';
import { linesRead } from '../../model-layer/index.ts';
import { readProject } from '../../projects/index.ts';
import { readPromptNames } from '../../prompt-names/index.ts';
import type { Job, JobContext, JobKind, JobOutcome } from '../../queue/index.ts';
import type { SceneJobTools, SceneProgress } from '../types/scene-job.ts';
import type { AskedLine, SceneRequest, TranslatedItem } from '../types/translation.ts';
import { answeredLines } from './answered-lines.ts';
import { checkpointOf, NO_PROGRESS, progressAfter, progressOf } from './scene-progress.ts';
import { CHUNK_LINES, FOLLOWING_LINES, PREVIOUS_LINES, sceneRequest } from './scene-request.ts';
import { translatorSystemPrompt, translatorUserPrompt } from './translator-prompt.ts';

/** The model field that translates. */
const ROLE = 'junior';
/** The class the queue gives an attempt whose work threw. */
const INTERNAL = 'internal';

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
interface Attempt extends ScenePlace {
  tools: SceneJobTools;
  context: JobContext;
  calls: AttemptCalls;
  jobId: number;
  workspaceId: string;
  /** How many lines the scene has. */
  lines: number;
  names: readonly PromptName[];
  /** The rules, the same for every request. */
  system: string;
}

type ChunkEnd =
  | { kind: 'passed'; progress: SceneProgress }
  | { kind: 'ended'; outcome: JobOutcome };

/** A line whose text was not written, and why. */
interface RefusedLine {
  line: AskedLine;
  reason: TranslationRefusal;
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
  let progress = progressOf(job.checkpoint) ?? NO_PROGRESS;
  const scene = await sceneOf(tools.db, job);
  const attempt: Attempt = { tools, context, calls, jobId, workspaceId, ...scene };
  while (progress.next < attempt.lines) {
    if (context.signal.aborted || context.shouldHandBack()) {
      return HAND_BACK;
    }
    const end = await translateChunk(attempt, progress);
    if (end.kind === 'ended') {
      return end.outcome;
    }
    progress = end.progress;
  }
  // A chunk with nothing to ask for makes no checkpoint of its own.
  const isKept = await context.checkpoint(checkpointOf(progress), nothing);
  return isKept ? { kind: 'done', write: nothing } : HAND_BACK;
}

/** What the attempt reads once, before its first chunk. */
async function sceneOf(
  db: Database,
  { workspaceId, projectId, scope: sceneId, basis }: Job,
): Promise<ScenePlace & Pick<Attempt, 'lines' | 'names' | 'system'>> {
  const { language } = jobBasis.parse(basis);
  if (projectId === null) {
    throw new Error('the job names no project');
  }
  const project = await readProject(db, workspaceId, projectId);
  const scene = await readScene(db, projectId, sceneId);
  if (project === null || scene === null) {
    throw new Error('the scene is no longer in the project');
  }
  const names = await readPromptNames(db, projectId, language);
  const system = translatorSystemPrompt({
    sourceLang: languageName(project.sourceLanguage),
    targetLang: languageName(language),
    sourceTag: project.sourceLanguage,
    targetTag: language,
    styleGuide: '',
  });
  return { projectId, sceneId, language, lines: scene.lines, names, system };
}

/** Goes through the chunk that begins where the job stands. */
async function translateChunk(attempt: Attempt, progress: SceneProgress): Promise<ChunkEnd> {
  const { context, calls, system } = attempt;
  const request = await requestOf(attempt, progress.next);
  if (request.prompt === null) {
    const next = progress.next + CHUNK_LINES;
    const { kept } = request;
    return {
      kind: 'passed',
      progress: progressAfter(progress, { next, written: 0, kept, missed: [] }),
    };
  }
  const result = await calls.call({
    field: ROLE,
    system,
    user: translatorUserPrompt(request.prompt),
    schema: translationChunkOutput,
    shown: translationChunkShape,
    signal: context.signal,
    readLines: linesRead,
  });
  if (result.kind === 'failed') {
    const { classified, reason } = result;
    const { errorClass } = classified;
    return { kind: 'ended', outcome: { kind: 'failed', errorClass, reason } };
  }
  if (result.kind !== 'ok' || context.signal.aborted) {
    return { kind: 'ended', outcome: HAND_BACK };
  }
  const written = await writeChunk(attempt, progress, request, result.data.items);
  return written === null
    ? { kind: 'ended', outcome: HAND_BACK }
    : { kind: 'passed', progress: written };
}

async function requestOf(attempt: Attempt, from: number): Promise<SceneRequest> {
  const { tools, projectId, sceneId, language, names } = attempt;
  const rows = await readSceneLines(tools.db, {
    projectId,
    sceneId,
    language,
    from: from - PREVIOUS_LINES,
    to: from + CHUNK_LINES + FOLLOWING_LINES,
  });
  const lines = rows.map((row) => ({ ...row, isClosed: row.notTranslatedReason !== null }));
  return sceneRequest(lines, from, names);
}

/**
 * Writes the texts of the answer with the job's checkpoint, and tells the pages. Gives where the
 * job stands after it; null when the attempt no longer owns the job.
 */
async function writeChunk(
  attempt: Attempt,
  progress: SceneProgress,
  { asked, kept }: SceneRequest,
  items: readonly TranslatedItem[],
): Promise<SceneProgress | null> {
  const { context, calls, jobId, projectId, language } = attempt;
  const next = progress.next + CHUNK_LINES;
  const { texts, missed } = answeredLines(asked, items);
  const planned = progressAfter(progress, { next, written: texts.length, kept, missed });
  const source = { changedBy: 'model', modelId: calls.usage().modelId ?? null, jobId } as const;
  const refused: RefusedLine[] = [];
  const isWritten = await context.checkpoint(checkpointOf(planned), async (transaction) => {
    for (const { line, text } of texts) {
      const { lineId, expected } = line;
      const write = { projectId, lineId, language, text, expected, source };
      const end = await writeTranslationIn(transaction, write);
      if (end.kind === 'refused') {
        refused.push({ line, reason: end.reason });
      }
    }
  });
  if (!isWritten) {
    return null;
  }
  if (refused.length === 0) {
    tellChanged(attempt);
    return planned;
  }
  // The counts went in with the writes, before a refusal could be known: they are put right at
  // once, whatever the run asks meanwhile, or a page would show a line as written that is not.
  const lost = refused.filter(({ reason }) => reason !== 'human_line').map(({ line }) => line);
  const corrected = progressAfter(progress, {
    next,
    written: texts.length - refused.length,
    // A human changed the line while the model worked: his text stands.
    kept: kept + refused.length - lost.length,
    missed: [...missed, ...lost],
  });
  const isCorrected = await context.checkpoint(checkpointOf(corrected), nothing);
  tellChanged(attempt);
  return isCorrected ? corrected : null;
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
