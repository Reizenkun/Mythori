import { randomUUIDv7 } from 'node:crypto';
import {
  PROJECT_NOT_FOUND,
  SCENE_NOT_FOUND,
  sceneTranslationAnswer,
  TRANSLATE_SCENE_KIND,
  TRANSLATION_IN_PROGRESS,
  translateAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import { sql } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { jobs, runs, workspaces } from '../../database/index.ts';
import { createEventStore, EventHub } from '../../events/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { Queue } from '../../queue/index.ts';
import { createQueue } from '../../queue/index.ts';
import type { RunControl } from '../../runs/index.ts';
import { createRunControl } from '../../runs/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import type { TestProject } from '../../test-project/index.ts';
import { buildTestProject } from '../../test-project/index.ts';
import { translationRoutes } from '../routes.ts';
import { NO_PROGRESS } from '../tools/scene-progress.ts';
import { answerTo, MODEL_ID, sceneWork, textOf } from './scene-work.ts';

interface Answer {
  status: number;
  body: unknown;
}

let database: TestDatabase;
let queue: Queue;
let control: RunControl;
let app: AnyElysia;
/** Two projects of the workspace the routes serve, and one of another workspace. */
let project: TestProject;
let neighbour: TestProject;
let foreign: TestProject;
const foreignWorkspaceId = randomUUIDv7();

beforeAll(async () => {
  database = await openTestDatabase();
  const { db, userId, workspaceId } = database;
  queue = createQueue(db);
  control = createRunControl({ db, hub: new EventHub(createEventStore(db)) });
  const access = () => ({ db, queue, control, workspaceId, userId });
  app = new Elysia().use(invalidRequestAnswer()).use(translationRoutes(access));
  project = await buildTestProject(db, database, { scenes: [[{}, {}]] });
  neighbour = await buildTestProject(db, database, { scenes: [[{}]] });
  await db.insert(workspaces).values({ id: foreignWorkspaceId, name: '', ownerId: userId });
  foreign = await buildTestProject(
    db,
    { userId, workspaceId: foreignWorkspaceId },
    { scenes: [[{}]] },
  );
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await database.db.execute(sql`truncate ${jobs}, ${runs} restart identity cascade`);
}, TEST_DATABASE_TIMEOUT_MS);

function firstSceneOf({ scenes }: TestProject): string {
  return scenes[0]?.id ?? '';
}

function pathOf(projectId: string, sceneId: string): string {
  return `/api/projects/${projectId}/scenes/${sceneId}/translation`;
}

async function send(path: string, init: RequestInit = {}): Promise<Answer> {
  const response = await app.handle(new Request(`http://localhost${path}`, init));
  return { status: response.status, body: await response.json() };
}

function post(
  { projectId, sceneId } = { projectId: project.id, sceneId: firstSceneOf(project) },
  language: string = project.language,
): Promise<Answer> {
  const headers = { 'content-type': 'application/json' };
  const body = JSON.stringify({ language });
  return send(pathOf(projectId, sceneId), { method: 'POST', headers, body });
}

function get(
  { projectId, sceneId } = { projectId: project.id, sceneId: firstSceneOf(project) },
): Promise<Answer> {
  return send(pathOf(projectId, sceneId));
}

function cancel(
  { projectId, sceneId } = { projectId: project.id, sceneId: firstSceneOf(project) },
): Promise<Answer> {
  return send(`${pathOf(projectId, sceneId)}/cancel`, { method: 'POST' });
}

/** A scene of 45 lines with a model's texts, whose job was cancelled during its second request. */
async function cancelledMidway() {
  const line = { versions: [{ text: 'from before' }] };
  const work = await sceneWork(
    database,
    Array.from({ length: 45 }, () => line),
  );
  const answers: Answer[] = [];
  const outcome = await work.pass(async (rows, call) => {
    if (call === 2) {
      answers.push(await cancel(work));
    }
    return answerTo(rows);
  });
  return { work, outcome, answers };
}

function standing() {
  const { workspaceId } = database;
  const scope = firstSceneOf(project);
  return queue.standing({ workspaceId, projectId: project.id, kind: TRANSLATE_SCENE_KIND, scope });
}

function refused(status: number, code: string): Answer {
  return { status, body: { error: { code } } };
}

/** The scenes the routes do not find, each with the code of its refusal. */
const UNKNOWN: [string, string, () => { projectId: string; sceneId: string }][] = [
  [
    'a project of another workspace',
    PROJECT_NOT_FOUND,
    () => ({ projectId: foreign.id, sceneId: firstSceneOf(foreign) }),
  ],
  [
    'a scene of another project',
    SCENE_NOT_FOUND,
    () => ({ projectId: project.id, sceneId: firstSceneOf(neighbour) }),
  ],
];

describe('POST the translation of a scene', () => {
  test('puts the job of the scene into the queue and starts the run', async () => {
    const { status, body } = await post();
    const job = await standing();
    expect({ status, body }).toEqual({
      status: 200,
      body: { jobId: job?.id, runState: 'running' },
    });
    expect(translateAnswer.parse(body)).toEqual(body);
    expect(job).toMatchObject({ status: 'queued', checkpoint: null });
    const rows = await database.db.select().from(jobs);
    expect(rows).toMatchObject([{ id: job?.id, basis: { language: project.language } }]);
  });

  test('knows the scene however the path spells the ids', async () => {
    const { body } = await post();
    const inCapitals = {
      projectId: project.id.toUpperCase(),
      sceneId: firstSceneOf(project).toUpperCase(),
    };
    expect(inCapitals.sceneId).not.toBe(firstSceneOf(project));
    expect(await post(inCapitals)).toEqual(refused(409, TRANSLATION_IN_PROGRESS));
    const { id } = (await standing()) ?? {};
    expect(body).toMatchObject({ jobId: id });
    expect(await get(inCapitals)).toMatchObject({ status: 200, body: { job: { id } } });
  });

  test('tells that the run is paused, and leaves it so', async () => {
    const { workspaceId, userId } = database;
    await control.start({ workspaceId, startedBy: userId });
    await control.pause(workspaceId);
    expect(await post()).toMatchObject({ status: 200, body: { runState: 'paused' } });
    expect(await control.liveOf(workspaceId)).toMatchObject({ state: 'paused' });
  });

  test('is refused while a job of the scene waits or runs, and queues it again after', async () => {
    const { workspaceId } = database;
    const { body } = await post();
    expect(await post()).toEqual(refused(409, TRANSLATION_IN_PROGRESS));
    const claimed = await queue.claim('test worker', { workspaceId }, 60_000);
    if (claimed === null) {
      throw new Error('the job is not there to claim');
    }
    expect(await post()).toEqual(refused(409, TRANSLATION_IN_PROGRESS));
    await queue.complete(claimed, async () => undefined);
    expect(await post()).toEqual({ status: 200, body });
    expect(await standing()).toMatchObject({ status: 'queued' });
  });

  test.each(UNKNOWN)('does not find %s, and starts nothing', async (_, code, place) => {
    expect(await post(place())).toEqual(refused(404, code));
    expect(await database.db.$count(jobs)).toBe(0);
    expect(await control.live()).toEqual([]);
  });

  test('is refused for a language the project is not translated into, and starts nothing', async () => {
    const issues = [{ path: 'language', message: expect.any(String) }];
    const error = { code: 'request.invalid', on: 'body', issues };
    expect(await post(undefined, 'fr')).toEqual({ status: 422, body: { error } });
    expect(await database.db.$count(jobs)).toBe(0);
    expect(await control.live()).toEqual([]);
  });
});

describe('GET the job of a scene', () => {
  test('has none before the translation is asked for, then one that waits', async () => {
    expect(await get()).toEqual({ status: 200, body: { job: null } });
    await post();
    const job = { id: (await standing())?.id, status: 'queued', errorClass: null, reason: null };
    expect(await get()).toEqual({ status: 200, body: { job: { ...job, progress: null } } });
  });

  test('counts a line a human saved during the call as kept, also when the run is paused right after it', async () => {
    const work = await sceneWork(
      database,
      Array.from({ length: 45 }, () => ({})),
    );
    let isPaused = false;
    await work.pass(
      async (rows) => {
        await work.saveAsHuman(1, 'by a human');
        isPaused = true;
        return { ...answerTo(rows.slice(0, -1)), leftOut: ['reasoning'] };
      },
      { shouldHandBack: () => isPaused },
    );
    const { status, body } = await get(work);
    const counts = { next: 40, written: 38, kept: 1, missed: 1, missedAt: [40] };
    const progress = { ...NO_PROGRESS, ...counts, reasoningLeftOut: 1 };
    const job = { id: work.jobId, status: 'queued', errorClass: null, reason: null, progress };
    expect({ status, body }).toEqual({ status: 200, body: { job } });
    expect(sceneTranslationAnswer.parse(body)).toEqual(body);
  });

  test.each([
    ['refusal', 'refused'],
    ['truncated', 'cutOff'],
    ['invalid_json', 'unreadable'],
  ] as const)('counts the lines of a request that ended as %s', async (errorClass, reason) => {
    const work = await sceneWork(database, [{}, {}]);
    await work.pass(() => ({ kind: 'failed', classified: { errorClass, detail: 'a detail' } }));
    const { status, body } = await get(work);
    const progress = { ...NO_PROGRESS, next: 40, missed: 2, [reason]: 2, missedAt: [1, 2] };
    const job = { id: work.jobId, status: 'done', errorClass: null, reason: null, progress };
    expect({ status, body }).toEqual({ status: 200, body: { job } });
    expect(sceneTranslationAnswer.parse(body)).toEqual(body);
  });

  test('tells why the job failed', async () => {
    const work = await sceneWork(database, [{}]);
    const classified = { errorClass: 'transient', detail: 'a detail' } as const;
    await work.pass(() => ({ kind: 'failed', classified, reason: 'the words of the service' }));
    const job = { status: 'failed', errorClass: 'transient', reason: 'the words of the service' };
    expect(await get(work)).toMatchObject({ status: 200, body: { job } });
  });

  test.each(UNKNOWN)('does not find %s', async (_, code, place) => {
    expect(await get(place())).toEqual(refused(404, code));
  });
});

describe("POST the cancel of a scene's translation", () => {
  test('cancels a job that waits, and nothing takes it', async () => {
    await post();
    const id = (await standing())?.id;
    const job = { id, status: 'cancelled', errorClass: null, reason: null, progress: null };
    const { status, body } = await cancel();
    expect({ status, body }).toEqual({ status: 200, body: { job } });
    expect(sceneTranslationAnswer.parse(body)).toEqual(body);
    expect(await get()).toEqual({ status: 200, body: { job } });
    const { workspaceId } = database;
    expect(await queue.claim('test worker', { workspaceId }, 60_000)).toBeNull();
  });

  test('of a job at work keeps what it wrote, and writes nothing of the request that is out', async () => {
    const { work, outcome, answers } = await cancelledMidway();
    const progress = { ...NO_PROGRESS, next: 40, written: 40 };
    const reasons = { errorClass: null, reason: null };
    const job = { id: work.jobId, status: 'cancelled', ...reasons, progress };
    expect(answers).toEqual([{ status: 200, body: { job } }]);
    expect(await get(work)).toEqual({ status: 200, body: { job } });
    expect(outcome).toEqual({ kind: 'handBack', usage: { modelId: MODEL_ID, calls: 2 } });
    const texts = (await work.lines()).map(({ translation }) => translation?.text);
    const written = Array.from({ length: 40 }, (_, index) => textOf(`line ${index + 1}`));
    expect(texts).toEqual([...written, ...Array.from({ length: 5 }, () => 'from before')]);
  });

  test('leaves the scene free to be translated again, from its first line', async () => {
    const { work } = await cancelledMidway();
    const asked = await post(work, work.language);
    expect(asked).toEqual({ status: 200, body: { jobId: work.jobId, runState: 'running' } });
    const job = { id: work.jobId, status: 'queued', progress: null };
    expect(await get(work)).toMatchObject({ status: 200, body: { job } });
  });

  test('leaves a job that is done as it is', async () => {
    const work = await sceneWork(database, [{}]);
    await work.pass();
    const before = await get(work);
    expect(before).toMatchObject({ status: 200, body: { job: { status: 'done' } } });
    expect(await cancel(work)).toEqual(before);
    expect(await get(work)).toEqual(before);
  });

  test('has no job to tell of for a scene nobody asked to translate', async () => {
    expect(await cancel()).toEqual({ status: 200, body: { job: null } });
  });

  test.each(UNKNOWN)('does not find %s, and cancels nothing', async (_, code, place) => {
    const { workspaceId } = database;
    const kind = TRANSLATE_SCENE_KIND;
    for (const [owner, { id: projectId, scenes }] of [
      [workspaceId, neighbour],
      [foreignWorkspaceId, foreign],
    ] as const) {
      const scope = scenes[0]?.id ?? '';
      await queue.requeueUnlessActive({ workspaceId: owner, projectId, kind, scope });
    }
    expect(await cancel(place())).toEqual(refused(404, code));
    const rows = await database.db.select({ status: jobs.status }).from(jobs);
    expect(rows).toEqual([{ status: 'queued' }, { status: 'queued' }]);
  });
});
