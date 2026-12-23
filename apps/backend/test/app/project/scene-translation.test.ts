import { setTimeout as delay } from 'node:timers/promises';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import type { ServiceStub } from '@mythori/data/test-service/index.ts';
import { startServiceStub } from '@mythori/data/test-service/index.ts';
import { readFrames } from '@mythori/data/test-stream/index.ts';
import {
  linesAnswer,
  PROJECTS_PATH,
  sceneTranslationAnswer,
  translateAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { jobKinds } from '../../../src/tools/open-data/job-kinds.ts';
import { readyBacking } from '../../location/fake-data.ts';
import { FRAME_WAIT_MS, liveBackend } from '../live-backend.ts';
import { answerWith, numberedLines } from './numbered-lines.ts';

// Made up, and shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';
const LINES_CHANGED = 'event: lines.changed\n';
// From the request to what the job leaves: the loop's lead and its pass, the claim, the call of
// the service and the writes, none of which the test controls.
const JOB_WAIT_MS = 60_000;
const POLL_MS = 20;
// Ten waits for an answer or a frame, two for the job, and room.
const TEST_TIMEOUT_MS = 10 * FRAME_WAIT_MS + 2 * JOB_WAIT_MS + 10_000;
// The listener's close and the loop's stop, which passes its loop by after 20 s, the database's
// own close, and room.
const CLOSING_TIMEOUT_MS = 70_000 + TEST_DATABASE_TIMEOUT_MS;

let database: TestDatabase | undefined;
let backend: Awaited<ReturnType<typeof liveBackend>>;
let stub: ServiceStub | undefined;
/** What the kinds of job wrote to their journal. */
const faults: string[] = [];
/** Ends the stream of events the test opened, whatever came of the test. */
const leave = new AbortController();

beforeAll(async () => {
  database = await openTestDatabase();
  stub = await startServiceStub({
    apiKey: KEY,
    models: [{ id: MODEL_ID }],
    chat: (request) =>
      answerWith(numberedLines(request).map(({ n, source }) => ({ n, text: `T ${source}` }))),
  });
  const { masterKey } = readyBacking();
  // The program's own kinds, as its entry makes them.
  const kinds = jobKinds(masterKey, (text) => void faults.push(text));
  backend = await liveBackend(database, { kinds });
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  leave.abort();
  try {
    await backend?.close();
  } finally {
    await stub?.close();
    await database?.close();
  }
}, CLOSING_TIMEOUT_MS);

/** The body of the backend's answer, which is a 200. */
async function ask(method: string, path: string, json?: unknown): Promise<unknown> {
  const { baseUrl, headers } = backend;
  const answer = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
    signal: AbortSignal.timeout(FRAME_WAIT_MS),
  });
  const body: unknown = await answer.json();
  expect({ path, status: answer.status, body }).toMatchObject({ status: 200 });
  return body;
}

/** Adds the stand-in as a service and gives its model to the role that translates. */
async function chooseStandIn(baseUrl: string): Promise<void> {
  const service = { name: 'service', kind: 'openai-compatible', baseUrl, apiKey: KEY };
  const { id } = (await ask('POST', '/api/model-services', service)) as { id: string };
  const choice = { serviceId: id, modelId: MODEL_ID, params: {} };
  await ask('PUT', '/api/model-choices/junior', choice);
}

/** The stream of the backend's events past its first ping: it hears what is told from then on. */
async function openEvents() {
  const { baseUrl, headers } = backend;
  const stream = readFrames(
    await fetch(`${baseUrl}/api/events`, { headers, signal: leave.signal }),
  );
  await stream.until((frames) => frames.length > 0, FRAME_WAIT_MS);
  return stream;
}

async function untilDone(path: string): Promise<SceneJob> {
  const deadline = performance.now() + JOB_WAIT_MS;
  for (;;) {
    const { job } = sceneTranslationAnswer.parse(await ask('GET', path));
    if (job?.status === 'done') {
      return job;
    }
    if (performance.now() >= deadline) {
      throw new Error(`the job is not done after ${JOB_WAIT_MS} ms: ${JSON.stringify(job)}`);
    }
    await delay(POLL_MS);
  }
}

test('the way from the request for a translation to the texts on the page and an edit of one', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  if (database === undefined || stub === undefined) {
    throw new Error('the database or the stand-in is not there');
  }
  // The stand-in's texts repeat the original: Chinese is written in the same letters, and a write
  // into another language would refuse them.
  const { id, language, scenes } = await buildTestProject(database.db, database, {
    language: 'zh-Hans',
    scenes: [[{ source: '物語 𠮷' }, { speaker: 'A' }, {}]],
  });
  await chooseStandIn(stub.baseUrl);
  const projectPath = `${PROJECTS_PATH}/${id}`;
  const scenePath = `${projectPath}/scenes/${scenes[0]?.id}`;
  const linesPath = `${scenePath}/lines?from=0&to=200`;
  const stream = await openEvents();
  const isTold = (times: number) => (frames: readonly string[]) =>
    frames.filter((frame) => frame.startsWith(LINES_CHANGED)).length >= times;

  const asked = translateAnswer.parse(await ask('POST', `${scenePath}/translation`, { language }));
  expect(asked.runState).toBe('running');

  await stream.until(isTold(1), JOB_WAIT_MS);
  const { lines } = linesAnswer.parse(await ask('GET', linesPath));
  expect(lines.map(({ translation }) => translation)).toEqual(
    ['T 物語 𠮷', 'T line 2', 'T line 3'].map((text) => ({ text, seq: 1, lastChangedBy: 'model' })),
  );
  expect(await untilDone(`${scenePath}/translation`)).toEqual({
    id: asked.jobId,
    status: 'done',
    errorClass: null,
    reason: null,
    progress: {
      next: 40,
      written: 3,
      kept: 0,
      missed: 0,
      refused: 0,
      cutOff: 0,
      unreadable: 0,
      outdated: 0,
      sourceLeft: 0,
      requestMark: 0,
      reasoningLeftOut: 0,
      missedAt: [],
    },
  });

  const [line] = lines;
  await ask('PUT', `${projectPath}/lines/${line?.id}/translation`, {
    language,
    text: 'by a human',
    expectedSeq: 1,
    sourceRevision: line?.sourceRevision,
  });
  await stream.until(isTold(2), FRAME_WAIT_MS);
  expect([...backend.journal, ...faults]).toEqual([]);
});
