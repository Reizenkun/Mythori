import { type ELDHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import { Elysia } from 'elysia';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { HubEvent } from '../../../../../events/index.ts';
import { randomMasterKey } from '../../../../../keys/index.ts';
import { modelServicesRoutes } from '../../../../../model-services/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { Fault } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../../queue-database.ts';
import { emptyWork, kindOf, PASS_WAIT_MS, runRow, until } from '../work-bench.ts';
import { LOOP_TEST_TIMEOUT_MS, loopBench } from './loop-bench.ts';

const KIND = 'check';
// The places of the junior role the workspace gives: the works the loop keeps going at once.
const AT_ONCE = 10;
const JOBS = 100;
// An ask is due every 50 ms, whether or not the asks before it have answered.
const ASK_EVERY_MS = 50;
// The asks before the baseline, not kept: they open a connection before anything is measured.
const WARM_UP_ASKS = 10;
// The asks of the baseline: the loop leads and the queue is empty.
const BASELINE_ASKS = 60;
// The fewest asks measured while every place that empties is filled again.
const MIN_MEASURED = 100;
// More asks out at once fail the series.
const MOST_ASKS_OUT = 100;
// The longest the warm-up and the baseline take together.
const BASELINE_WAIT_MS = 30_000;
// The longest the series beside the run takes.
const ANSWERS_WAIT_MS = 90_000;
// The limit on the median answer while the jobs run, over the baseline's median.
const ANSWER_DELAY_LIMIT_MS = 100;
// The limit on the 95th percentile of the answers while the jobs run.
const ANSWER_TAIL_LIMIT_MS = 450;
// How often the histograms of the event loop's delay look.
const DELAY_RESOLUTION_MS = 10;

/**
 * One answer, by performance.now(): when its ask was due; ms, from the due moment to the end of
 * its body, which the guards judge; and sentMs, from its sending to the end of its body. ms also
 * holds the wait of the timer that sent the ask: on Windows a timer fires on a tick of about
 * 15.6 ms. sentMs is the route's answer alone.
 */
interface Asked {
  due: number;
  ms: number;
  sentMs: number;
}

/** What a series of asks is given. */
interface SeriesAsk {
  // Absolute, by performance.now().
  deadline: number;
  // The test's: ending.signal.
  signal: AbortSignal;
  // Asked before each sending.
  isOver(sent: number, nextDue: number): boolean;
  // The reason when the deadline passes.
  late(out: number): string;
}

/** What the works of the kind have done, and the two moments of the window, by performance.now(). */
interface Works {
  begun: number;
  ended: number;
  underWay: number;
  mostUnderWay: number;
  // Set when the works begun reach AT_ONCE.
  windowStart: number | undefined;
  // Set when the works ended reach JOBS - AT_ONCE + 1: from then on no job is left to claim.
  windowEnd: number | undefined;
}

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

/** The time at the share p of the times sorted, undefined for none: the median at 0.5. */
function percentile(times: readonly number[], p: number): number | undefined {
  if (times.length === 0) {
    return undefined;
  }
  const sorted = times.toSorted((one, other) => one - other);
  return sorted[Math.ceil(p * sorted.length) - 1];
}

/** The median, 95th percentile and maximum of the times; n/a for none. */
function spread(times: readonly number[]): string {
  const shown = (p: number): string => {
    const time = percentile(times, p);
    return time === undefined ? 'n/a' : `${time.toFixed(1)} ms`;
  };
  return `median ${shown(0.5)}, 95th percentile ${shown(0.95)}, maximum ${shown(1)}`;
}

/**
 * A line of the answers, from the due moment and from the sending, and of the event loop's delay
 * while they were asked; n/a for none.
 */
function summary(what: string, asked: readonly Asked[], delay: ELDHistogram): string {
  const delayShown = (nanoseconds: number): string =>
    delay.count === 0 ? 'n/a' : `${(nanoseconds / 1e6).toFixed(1)} ms`;
  return (
    `${what}: ${asked.length}; from the due moment, judged: ${spread(asked.map((each) => each.ms))}; ` +
    `from the sending: ${spread(asked.map((each) => each.sentMs))}; ` +
    `the event loop's delay at p50 ${delayShown(delay.percentile(50))}, ` +
    `p99 ${delayShown(delay.percentile(99))}, maximum ${delayShown(delay.max)}`
  );
}

/**
 * Resolves after ms. On the signal's abort it clears its timer and rejects with the signal's
 * reason, at once when the signal has already aborted: the runner tells an abort by that value.
 */
function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A kind of the junior role whose works count themselves and wait a second and up to 350 ms more,
 * by their job's id. A work counts itself ended when its wait has resolved, so an aborted one is
 * not counted.
 */
function timedKind(): { kind: JobKind; works: Works } {
  const works: Works = {
    begun: 0,
    ended: 0,
    underWay: 0,
    mostUnderWay: 0,
    windowStart: undefined,
    windowEnd: undefined,
  };
  const kind = kindOf(
    KIND,
    async (context) => {
      works.begun += 1;
      works.underWay += 1;
      works.mostUnderWay = Math.max(works.mostUnderWay, works.underWay);
      if (works.begun === AT_ONCE) {
        works.windowStart = performance.now();
      }
      try {
        await waitFor(1000 + (context.claimed.job.id % 8) * 50, context.signal);
        works.ended += 1;
        if (works.ended === JOBS - AT_ONCE + 1) {
          works.windowEnd = performance.now();
        }
      } finally {
        works.underWay -= 1;
      }
      return { kind: 'done', write: async () => {} };
    },
    { role: 'junior' },
  );
  return { kind, works };
}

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

/**
 * The warm-up: asks one after another, not kept, each raced against the deadline and the test's
 * end. Each race's timer and listener go with it, whatever ends it.
 */
async function warmUp(deadline: number, signal: AbortSignal): Promise<void> {
  for (let each = 0; each < WARM_UP_ASKS; each += 1) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) {
      throw new Error(baselineLate(0));
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = (): void => {};
    const cut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(baselineLate(1))),
        Math.ceil(deadline - performance.now()),
      );
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([ask(), cut]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * A series of asks: ask number k is due at the series' start and k times ASK_EVERY_MS, sent
 * whether or not the asks before it have answered. Before each sending: the signal or a failed ask
 * ends the series with its reason; a passed deadline, with late(out); isOver stops the sending;
 * MOST_ASKS_OUT asks out fail it. Then it waits for the asks still out, up to the deadline: an
 * answer that came after it fails the series too. An ask still out when the series ends has its
 * handlers already: what it does later is dropped.
 */
async function askSeries(more: SeriesAsk): Promise<Asked[]> {
  const { deadline, signal } = more;
  const asked: Asked[] = [];
  let out = 0;
  let sent = 0;
  let failure: { error: unknown } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ends the current sleep at once; does nothing between sleeps.
  let wake = (): void => {};
  const onAbort = (): void => wake();
  signal.addEventListener('abort', onAbort, { once: true });
  const stopped = (): void => {
    signal.throwIfAborted();
    if (failure !== undefined) {
      throw failure.error;
    }
  };
  const late = (): void => {
    if (performance.now() >= deadline) {
      throw new Error(more.late(out));
    }
  };
  // Sleeps until the moment or the deadline, whichever comes first, with one timer.
  const sleepUntil = async (moment: number): Promise<void> => {
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, Math.ceil(Math.min(moment, deadline) - performance.now()));
    });
    clearTimeout(timer);
  };
  const start = performance.now();
  try {
    for (;;) {
      const due = start + sent * ASK_EVERY_MS;
      stopped();
      late();
      if (more.isOver(sent, due)) {
        break;
      }
      if (out >= MOST_ASKS_OUT) {
        throw new Error(`more than ${MOST_ASKS_OUT} answers would have been out at once`);
      }
      // A timer can wake up to a millisecond early: the checks run again until the moment is due.
      if (performance.now() < due) {
        await sleepUntil(due);
        continue;
      }
      sent += 1;
      out += 1;
      const sentAt = performance.now();
      void ask().then(
        () => {
          out -= 1;
          const end = performance.now();
          asked.push({ due, ms: Math.max(0, end - due), sentMs: end - sentAt });
          if (out === 0) {
            wake();
          }
        },
        (error: unknown) => {
          out -= 1;
          failure ??= { error };
          wake();
        },
      );
    }
    while (out > 0) {
      stopped();
      late();
      await sleepUntil(deadline);
    }
    // The last answer may have been a failure.
    stopped();
    // Or it came after the deadline, before the deadline's timer ran. The answers' own times are
    // read, not the clock: a series whose answers all came in time may get here late.
    const overdue = asked.filter((each) => each.due + each.ms >= deadline).length;
    if (overdue > 0) {
      throw new Error(more.late(overdue));
    }
    return asked;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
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
    const { kind, works } = timedKind();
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
    await warmUp(baselineDeadline, signal);
    const baselineHistogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
    baselineDelay = baselineHistogram;
    baselineHistogram.enable();
    let baseline: Asked[];
    try {
      baseline = await askSeries({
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
