import { type ELDHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createQueue } from '@mythori/data/queue/index.ts';
import type { Asked, Works } from '@mythori/data/test-answers/index.ts';
import {
  ANSWER_DELAY_LIMIT_MS,
  ANSWER_TAIL_LIMIT_MS,
  ANSWERS_WAIT_MS,
  AT_ONCE,
  askSeries,
  BASELINE_ASKS,
  BASELINE_WAIT_MS,
  DELAY_RESOLUTION_MS,
  JOBS,
  MIN_MEASURED,
  percentile,
  summary,
  timedKind,
  warmUp,
} from '@mythori/data/test-answers/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { RUN_PATH, runSnapshot, runStateAnswer } from '@mythori/shared/contract/run-api.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { liveBackend } from './live-backend.ts';

type LiveBackend = Awaited<ReturnType<typeof liveBackend>>;

const KIND = 'check';
const ASKED_PATH = '/api/model-services';
// The longest each step beside the two series takes: one request, the loop's lead, the enqueuing.
const STEP_WAIT_MS = 30_000;
const LEAD_POLL_MS = 10;
// The named limits sum to 270 s: five steps of 30, the baseline 30, the answers 90.
const TEST_TIMEOUT_MS = 300_000;
// The listener's close and the loop's stop, which passes its loop by after 20 s, and room.
const BACKEND_CLOSE_TIMEOUT_MS = 60_000;
// The share of the judged asks that may have met fewer jobs at work than nearly every place.
const FEWER_AT_WORK_SHARE = 0.1;
const LOOP_LINE = "backend: the queue's loop";

let database: TestDatabase;
let backend: LiveBackend | undefined;
let baselineDelay: ELDHistogram | undefined;
let runDelay: ELDHistogram | undefined;
// Aborted when the test ends: a body that resumes after its timeout does nothing more.
let ending = new AbortController();

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(() => {
  ending = new AbortController();
  backend = undefined;
  baselineDelay = undefined;
  runDelay = undefined;
});

afterEach(async () => {
  ending.abort(new Error('the test has ended'));
  baselineDelay?.disable();
  runDelay?.disable();
  await backend?.close();
}, BACKEND_CLOSE_TIMEOUT_MS);

/** One request: its answer's status, and its body read to the end. */
async function request(url: string, init: RequestInit = {}) {
  const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(STEP_WAIT_MS) });
  const body: unknown = await answer.json();
  return { status: answer.status, body };
}

/**
 * Asks the backend for the list of model services: it answers 200 with no service. Each ask gives
 * how many jobs were at work when it was sent, and is cut off after 30 s.
 */
function askOf({ baseUrl, headers }: LiveBackend, works: Works) {
  return async (signal: AbortSignal): Promise<number> => {
    const atWork = works.underWay;
    const limited = AbortSignal.any([signal, AbortSignal.timeout(STEP_WAIT_MS)]);
    const answer = await fetch(`${baseUrl}${ASKED_PATH}`, { headers, signal: limited });
    if (answer.status !== 200) {
      const told = await answer.text();
      throw new Error(`the list of model services answered ${answer.status}: ${told}`);
    }
    expect(await answer.json()).toEqual([]);
    return atWork;
  };
}

/** The reason of a baseline whose deadline passed. */
function baselineLate(out: number): string {
  return `the baseline's answers over HTTP had not all come within ${BASELINE_WAIT_MS} ms: ${out} were out`;
}

/** Resolves once the backend's loop leads the queue. */
async function untilLeading(served: LiveBackend, signal: AbortSignal): Promise<void> {
  const deadline = performance.now() + STEP_WAIT_MS;
  while (served.loop()?.isLeading() !== true) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) {
      const told = served.journal.join('');
      throw new Error(`the loop did not lead within ${STEP_WAIT_MS} ms; journal: ${told}`);
    }
    await delay(LEAD_POLL_MS);
  }
}

/** Puts the jobs into the queue of the backend's own database, one after another. */
async function enqueueJobs({ data }: LiveBackend, signal: AbortSignal): Promise<void> {
  const queue = createQueue(data.db);
  const { workspaceId } = data.account;
  const deadline = performance.now() + STEP_WAIT_MS;
  for (let scope = 0; scope < JOBS; scope += 1) {
    signal.throwIfAborted();
    await queue.enqueue({ workspaceId, kind: KIND, scope: `scope-${scope}` });
    if (performance.now() >= deadline) {
      throw new Error(`${scope + 1} of ${JOBS} jobs were enqueued within ${STEP_WAIT_MS} ms`);
    }
  }
}

/** The ids of the runs whose report the backend's hub has told since the call, kept up to date. */
function reportedRuns({ data }: LiveBackend): Set<number> {
  const reported = new Set<number>();
  data.hub.subscribe((event) => {
    if (event.type === 'run.report') {
      reported.add((event.payload as { runId: number }).runId);
    }
  });
  return reported;
}

/** How many jobs were at work at the asks: the least, the tenth percentile and the median. */
function atWorkLine(atWork: readonly number[]): string {
  const shown = (p: number): string => String(percentile(atWork, p) ?? 'n/a');
  const least = atWork.length === 0 ? 'n/a' : Math.min(...atWork);
  return (
    `jobs at work when those answers were asked: least ${least}, ` +
    `tenth percentile ${shown(FEWER_AT_WORK_SHARE)}, median ${shown(0.5)}`
  );
}

describe('answers over HTTP while ten jobs run', { timeout: TEST_TIMEOUT_MS }, () => {
  test('a route that reads the database answers within its limits while the loop keeps ten jobs at work', async () => {
    // Read once: the body goes by the signal of its own test, whatever the hooks make later.
    const { signal } = ending;
    const { kind, works } = timedKind({ name: KIND, atOnce: AT_ONCE, jobs: JOBS });
    const limits = async () => ({ junior: AT_ONCE });
    const served = await liveBackend(database, { kinds: [kind], limits });
    backend = served;
    const { baseUrl, headers, journal } = served;
    const ask = askOf(served, works);

    const refused = await request(`${baseUrl}${ASKED_PATH}`);
    expect(refused).toEqual({ status: 401, body: { error: { code: 'auth.token_invalid' } } });
    await untilLeading(served, signal);

    signal.throwIfAborted();
    const baselineDeadline = performance.now() + BASELINE_WAIT_MS;
    await warmUp(ask, baselineDeadline, signal, baselineLate);
    const baselineHistogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
    baselineDelay = baselineHistogram;
    baselineHistogram.enable();
    let baseline: Asked<number>[];
    try {
      baseline = await askSeries({
        ask,
        deadline: baselineDeadline,
        signal,
        isOver: (sent) => sent >= BASELINE_ASKS,
        late: baselineLate,
      });
    } finally {
      baselineHistogram.disable();
    }
    signal.throwIfAborted();
    console.log(summary('baseline answers over HTTP', baseline, baselineHistogram));

    await enqueueJobs(served, signal);
    signal.throwIfAborted();
    const reported = reportedRuns(served);
    const started = await request(`${baseUrl}${RUN_PATH}/start`, { method: 'POST', headers });
    expect(started).toMatchObject({ status: 200, body: { state: 'running' } });
    const { runId } = runStateAnswer.parse(started.body);

    signal.throwIfAborted();
    const runHistogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
    runDelay = runHistogram;
    runHistogram.enable();
    let answers: Asked<number>[];
    try {
      answers = await askSeries({
        ask,
        deadline: performance.now() + ANSWERS_WAIT_MS,
        signal,
        // Every moment due inside the window is asked, also after a stall; a run that ended
        // short ends the series at once.
        isOver: (_sent, nextDue) =>
          reported.has(runId) && (works.windowEnd === undefined || nextDue >= works.windowEnd),
        late: (out) =>
          `the run or an answer beside it had not ended within ${ANSWERS_WAIT_MS} ms: ` +
          `${works.begun} works begun, ${works.ended} ended, ${out} answers out; ` +
          `journal: ${journal.join('')}`,
      });
    } finally {
      runHistogram.disable();
    }

    signal.throwIfAborted();
    const { windowStart, windowEnd } = works;
    const measured =
      windowStart === undefined || windowEnd === undefined
        ? []
        : answers.filter((each) => each.due >= windowStart && each.due < windowEnd);
    const atWork = measured.map((each) => each.value);
    console.log(summary('answers over HTTP while the jobs ran', measured, runHistogram));
    console.log(atWorkLine(atWork));

    const shown = await request(`${baseUrl}${RUN_PATH}`, { headers });
    expect(shown.status).toBe(200);
    expect(runSnapshot.parse(shown.body).run).toMatchObject({ id: runId, state: 'ended' });
    expect(journal.filter((line) => line.startsWith(LOOP_LINE))).toEqual([]);
    expect(works).toMatchObject({ begun: JOBS, ended: JOBS, underWay: 0 });
    expect(works.mostUnderWay).toBe(AT_ONCE);
    expect(
      measured.length,
      'too few answers were measured while the jobs ran',
    ).toBeGreaterThanOrEqual(MIN_MEASURED);
    // The baseline holds every one of its asks: its series returns only when all have answered.
    const baselineTimes = baseline.map((each) => each.ms);
    const allowedMedian = (percentile(baselineTimes, 0.5) ?? Number.NaN) + ANSWER_DELAY_LIMIT_MS;
    const times = measured.map((each) => each.ms);
    expect(
      percentile(times, 0.5),
      'the median answer while the jobs ran, in ms',
    ).toBeLessThanOrEqual(allowedMedian);
    expect(percentile(times, 0.95), 'the 95th percentile of those answers, in ms').toBeLessThan(
      ANSWER_TAIL_LIMIT_MS,
    );
    expect(
      percentile(atWork, FEWER_AT_WORK_SHARE),
      'the tenth percentile of the jobs at work when those answers were asked',
    ).toBeGreaterThanOrEqual(AT_ONCE - 1);
  });
});
