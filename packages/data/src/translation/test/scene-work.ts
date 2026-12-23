import { TRANSLATE_SCENE_KIND } from '@mythori/shared/contract/projects-api.ts';
import type { TranslationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { asc, inArray } from 'drizzle-orm';
import { lineTranslations, lineTranslationVersions } from '../../database/index.ts';
import type { HubEvent } from '../../events/index.ts';
import { createEventStore, EventHub } from '../../events/index.ts';
import type { VersionSource } from '../../line-write/index.ts';
import { writeTranslation } from '../../line-write/index.ts';
import { readSceneLines } from '../../lines/index.ts';
import type { ModelCalls, RoleCallResult } from '../../model-calls/index.ts';
import type { Claimed, JobContext, JobOutcome, Queue } from '../../queue/index.ts';
import { createQueue } from '../../queue/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import type { TestLine } from '../../test-project/index.ts';
import { buildTestProject } from '../../test-project/index.ts';
import { progressOf } from '../tools/scene-progress.ts';
import { translateSceneKind } from '../tools/translate-scene.ts';

/** A lease no test outlives. */
const LEASE_MS = 60_000;
/** The model the stand-in says it is. */
export const MODEL_ID = 'model-of-the-test';

/** A numbered line of a request, as its prompt gives it. */
type Row = { n: number; source: string };
type Answer = RoleCallResult<TranslationChunkOutput>;
/** Answers a request by its numbered lines; `call` counts the requests of one attempt from 1. */
type Model = (rows: Row[], call: number) => Answer | Promise<Answer>;
/** The fields of an attempt's context a test replaces. */
type Over = Partial<JobContext> | ((context: JobContext) => Partial<JobContext>);

export const textOf = (source: string): string => `T ${source}`;

/** The answer with a text for each of the rows. */
export function answerTo(rows: readonly Row[]): Answer {
  return answerWith(rows.map(({ n, source }) => ({ n, text: textOf(source) })));
}

export function answerWith(items: TranslationChunkOutput['items']): Answer {
  return { kind: 'ok', data: { items }, isRepaired: false };
}

/** The numbered lines of the prompt. */
function rowsOf(user: string): Row[] {
  const [, chunk = ''] = user.split('# Chunk to translate\n');
  const [rows = ''] = chunk.split('\n\n');
  return rows.split('\n').map((row) => {
    const [, n, source = ''] = /^(\d+)\. \[\w+\] (.*)$/.exec(row) ?? [];
    return { n: Number(n), source };
  });
}

/** Puts the attempt's end into the queue, as its runner does. */
async function settle(queue: Queue, claimed: Claimed, outcome: JobOutcome): Promise<void> {
  if (outcome.kind === 'done') {
    await queue.complete(claimed, outcome.write, outcome.usage);
  } else if (outcome.kind === 'handBack') {
    await queue.handBack(claimed, outcome.usage);
  } else {
    const { errorClass, reason, usage } = outcome;
    await queue.fail(claimed, errorClass, { retry: false, reason, usage });
  }
}

/** A project of one scene with the lines given, the scene's job in the queue, and its attempts. */
export async function sceneWork(database: TestDatabase, lines: readonly TestLine[]) {
  const { db, userId, workspaceId } = database;
  const project = await buildTestProject(db, { userId, workspaceId }, { scenes: [lines] });
  const [scene] = project.scenes;
  if (scene === undefined) {
    throw new Error('the test project has no scene');
  }
  const { id: projectId, language } = project;
  const queue = createQueue(db);
  const key = { workspaceId, projectId, kind: TRANSLATE_SCENE_KIND, scope: scene.id };
  const ask = () => queue.requeueUnlessActive({ ...key, basis: { language } });
  const { id: jobId } = await ask();
  const hub = new EventHub(createEventStore(db));
  const events: HubEvent[] = [];
  hub.subscribe((event) => events.push(event));
  const faults: string[] = [];
  const requests: { system: string; user: string; rows: Row[] }[] = [];

  const standInCalls = (model: Model): ModelCalls => ({
    ofAttempt: () => {
      let calls = 0;
      return {
        call: async (request) => {
          calls += 1;
          const { system, user } = request;
          const rows = rowsOf(user);
          requests.push({ system, user, rows });
          const answer = await model(rows, calls);
          return answer.kind === 'ok'
            ? { ...answer, data: request.schema.parse(answer.data) }
            : answer;
        },
        usage: () => ({ modelId: MODEL_ID, calls }),
      };
    },
  });

  const save = async (position: number, text: string, source: VersionSource): Promise<void> => {
    const end = await writeTranslation(db, {
      projectId,
      lineId: scene.lineIds[position] ?? '',
      language,
      text,
      expected: { seq: null, sourceRevision: 1 },
      source,
    });
    if (end.kind !== 'written') {
      throw new Error(`the text was refused: ${end.reason}`);
    }
  };

  return {
    projectId,
    sceneId: scene.id,
    lineIds: scene.lineIds,
    language,
    jobId,
    queue,
    hub,
    events,
    faults,
    requests,
    /** Asks for the scene's translation once more, as the route does when the job has ended. */
    askAgain: async (): Promise<void> => {
      const { kind } = await ask();
      if (kind !== 'queued') {
        throw new Error('the job of the scene has not ended yet');
      }
    },
    /**
     * One attempt at the job, the model answering as given: a text for every line when left out.
     * `over` takes the place of fields of the attempt's context, or makes them from its own.
     */
    pass: async (model: Model = answerTo, over: Over = {}): Promise<JobOutcome> => {
      const claimed = await queue.claim('test worker', { workspaceId, projectId }, LEASE_MS);
      if (claimed === null) {
        throw new Error('the job of the scene is not there to claim');
      }
      const onFault = ({ message }: { message: string }) => faults.push(message);
      const kind = translateSceneKind({ db, calls: standInCalls(model), hub, onFault });
      const context: JobContext = {
        claimed,
        signal: new AbortController().signal,
        shouldHandBack: () => false,
        checkpoint: (where, write) => queue.checkpoint(claimed, where, write),
      };
      const replaced = typeof over === 'function' ? over(context) : over;
      const outcome = await kind.work({ ...context, ...replaced });
      await settle(queue, claimed, outcome);
      return outcome;
    },
    /** The scene's lines with their translations. */
    lines: () =>
      readSceneLines(db, {
        projectId,
        sceneId: scene.id,
        language,
        from: 0,
        to: lines.length,
      }),
    /**
     * The facts version of each line's translation, in the scene's order, as each table keeps it:
     * the latest one of several.
     */
    factsVersions: async (): Promise<(number | null | undefined)[][]> => {
      const kept: (number | null | undefined)[][] = [];
      for (const table of [lineTranslations, lineTranslationVersions]) {
        const rows = await db
          .select({ lineId: table.lineId, factsVersion: table.factsVersion })
          .from(table)
          .where(inArray(table.lineId, scene.lineIds))
          .orderBy(asc(table.factsVersion));
        const versions = new Map(rows.map(({ lineId, factsVersion }) => [lineId, factsVersion]));
        kept.push(scene.lineIds.map((lineId) => versions.get(lineId)));
      }
      return kept;
    },
    progress: async () => progressOf((await queue.standing(key))?.checkpoint ?? null),
    /** A human's save of the line at the position, which had no translation. */
    saveAsHuman: (position: number, text: string): Promise<void> =>
      save(position, text, { changedBy: 'human', authorId: userId }),
    /** Another model's write of the line at the position, which had no translation. */
    saveAsModel: (position: number, text: string): Promise<void> =>
      save(position, text, {
        changedBy: 'model',
        modelId: 'another-model',
        jobId,
        factsVersion: 0,
      }),
  };
}
