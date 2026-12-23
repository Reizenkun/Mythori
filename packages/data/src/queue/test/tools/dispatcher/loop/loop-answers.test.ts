import { type ELDHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import { Elysia } from 'elysia';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { HubEvent } from '../../../../../events/index.ts';
import { randomMasterKey } from '../../../../../keys/index.ts';
import { modelServicesRoutes } from '../../../../../model-services/index.ts';
import type { Asked } from '../../../../../test-answers/index.ts';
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
} from '../../../../../test-answers/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { Fault } from '../../../../types/dispatcher.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../../queue-database.ts';
import { emptyWork, PASS_WAIT_MS, runRow, until } from '../work-bench.ts';
import { LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

const KIND = 'check';

let database: QueueDatabase;
let bench: ReturnType<typeof loopBench> | undefined;
let baselineDelay: ELDHistogram | undefined;
let runDelay: ELDHistogram | undefined;
// Aborted when the test ends: a body that resumes after its timeout does nothing more.
let ending = new AbortController();

// Made once: a list decrypts nothing, but the routes' access holds a key.
const masterKey = randomMasterKey();
// Only the list is asked, which removes no hold: a call answers 500, and the ask fails with it.
const holdsLifted = (): never => {
  throw new Error('the list of model services removed a hold');
};
// The routes of the model services on the bench's own database object: the route and the loop
// share one pool. The access is read at each request, after beforeAll.
const app = new Elysia().use(
  modelServicesRoutes(() => {
    const { db, workspaceId } = database;
    return { db, workspaceId, masterKey, holdsLifted };
  }),
);

beforeAll(async () => {
  database = await openQueueDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

// The state is reset before the first wait, so that a failed emptying leaves nothing stale to
// afterEach.
beforeEach(async () => {
  ending = new AbortController();
  bench = undefined;
  baselineDelay = undefined;
  runDelay = undefined;
  await emptyWork(database.db);
}, TEST_ROWS_TIMEOUT_MS);

// The body is told first that the test has ended; then every loop stops, and every job's run
// ends, before the next test empties the tables.
afterEach(async () => {
  ending.abort(new Error('the test has ended'));
  baselineDelay?.disable();
  runDelay?.disable();
  await bench?.stopAll();
}, LOOP_TEST_TIMEOUT_MS);

/** One ask of the list of model services: it answers 200 with no service. */
async function ask(): Promise<void> {
  const answer = await app.handle(new Request('http://localhost/api/model-services'));
  if (answer.status !== 200) {
    throw new Error(`the list of model services answered ${answer.status}: ${await answer.text()}`);
  }
  expect(await answer.json()).toEqual([]);
}

/** The reason of a baseline whose deadline passed. */
function baselineLate(out: number): string {
  return `the baseline's answers had not all come within ${BASELINE_WAIT_MS} ms: ${out} were out`;
}

/** The faults, each with where it was told; none when there is none. */
function faultsText(faults: readonly Fault[]): string {
  if (faults.length === 0) {
    return 'none';
  }
  return faults.map((fault) => `${fault.where}: ${fault.message}`).join('; ');
}

/** Whether the run's report has been heard. */
function isReported(heard: readonly HubEvent[], runId: number): boolean {
  return heard.some(
    (event) => event.type === 'run.report' && (event.payload as { runId: number }).runId === runId,
  );
}

// The named limits sum to 150 s, under the test's timeout: the lead 30, the baseline 30, the
// answers 90.
describe('answers while ten jobs run', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('a route that reads the database answers within its limits beside the jobs of the loop: ten at work at one moment, and never more', async () => {
    // Read once: the body goes by the signal of its own test, whatever the hooks make later.
    const { signal } = ending;
    const { kind, works } = timedKind({ name: KIND, atOnce: AT_ONCE, jobs: JOBS });
    // The rest between passes is the program's default, not the bench's 20 ms: the program never
    // makes fifty passes a second.
    const made = loopBench(database, [kind], {
      limits: async () => ({ junior: AT_ONCE }),
      timing: { lookAgainMs: 2_000 },
    });
    bench = made;

    signal.throwIfAborted();
    const loop = made.start();
    await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);

    signal.throwIfAborted();
    const baselineDeadline = performance.now() + BASELINE_WAIT_MS;
    await warmUp(ask, baselineDeadline, signal, baselineLate);
    const baselineHistogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
    baselineDelay = baselineHistogram;
    baselineHistogram.enable();
    let baseline: Asked[];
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
    console.log(summary('baseline answers', baseline, baselineHistogram));

    for (let scope = 0; scope < JOBS; scope += 1) {
      signal.throwIfAborted();
      await made.queue.enqueue(database.job(KIND, `scope-${scope}`));
    }
    signal.throwIfAborted();
    const run = await made.startRun(database.workspaceId);
    loop.nudge();

    signal.throwIfAborted();
    const runHistogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
    runDelay = runHistogram;
    runHistogram.enable();
    let answers: Asked[];
    try {
      answers = await askSeries({
        ask,
        deadline: performance.now() + ANSWERS_WAIT_MS,
        signal,
        // Every moment due inside the window is asked, also after a stall; a run that ended
        // short ends the series at once.
        isOver: (_sent, nextDue) =>
          isReported(made.heard, run.id) &&
          (works.windowEnd === undefined || nextDue >= works.windowEnd),
        late: (out) =>
          `the run or an answer beside it had not ended within ${ANSWERS_WAIT_MS} ms: ` +
          `${works.begun} works begun, ${works.ended} ended, ${out} answers out; ` +
          `faults: ${faultsText(made.faults)}`,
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

    signal.throwIfAborted();
    console.log(summary('answers while the jobs ran', measured, runHistogram));

    expect((await runRow(database.db, run.id)).state).toBe('ended');
    expect(made.faults).toEqual([]);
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
  });
});
