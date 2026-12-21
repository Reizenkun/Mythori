import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../../queue-database.ts';
import { countingKind, emptyWork, gate, PASS_TEST_TIMEOUT_MS, passBench } from '../work-bench.ts';

const KIND = 'check';
// The places of the junior role the workspace gives: the jobs a round holds in hand at once.
const AT_ONCE = 10;
// The rounds measured; one more, the first, opens the pool's connections and is not.
const ROUNDS = 9;
// The passes of each round that find every place taken.
const STEADY_PASSES = 20;
// Each round takes ten jobs, so at least 1,000 wait through every measured pass.
const JOBS = 1_000 + (ROUNDS + 1) * AT_ONCE;
// How many enqueues go at once while the jobs are added.
const ENQUEUED_AT_ONCE = 10;
// The longest one pass may take: past it the test fails with its reason, not with its timeout.
const PASS_LIMIT_MS = 30_000;
// The limit on the median pass that fills the free places. It guards against a pass that grows.
// Measured on 2026-12-21, with no other heavy run on the machine and at least 1,000 jobs waiting:
// a median of 65.7 ms.
const FILLING_PASS_LIMIT_MS = 450;
// The limit on the median pass that finds every place taken. It guards against a pass that grows.
// Measured on 2026-12-21, with no other heavy run on the machine and at least 1,000 jobs waiting:
// a median of 1.3 ms.
const STEADY_PASS_LIMIT_MS = 100;

type Bench = ReturnType<typeof passBench>;
type Gate = ReturnType<typeof gate>;

/** The times of one round, in milliseconds: its filling pass and each of its steady passes. */
interface RoundTimes {
  filling: number;
  steady: number[];
}

let database: QueueDatabase;
let bench: Bench | undefined;
// Opens the gate of the current round; does nothing before the first round.
let openGate: () => void = () => {};
// Aborted when the test ends: a body that resumes after its timeout does nothing more.
let ending = new AbortController();

beforeAll(async () => {
  database = await openQueueDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

// The state is reset before the first wait, so that a failed emptying leaves nothing stale to
// afterEach.
beforeEach(async () => {
  ending = new AbortController();
  bench = undefined;
  openGate = () => {};
  await emptyWork(database.db);
});

// The body is told first that the test has ended; then the works at the gate are let go, and
// their ends waited for, before the next test empties the tables.
afterEach(async () => {
  ending.abort(new Error('the test has ended'));
  openGate();
  await bench?.settle();
}, PASS_TEST_TIMEOUT_MS);

/** The time at the share p of the times sorted, undefined for none: the median at 0.5. */
function percentile(times: readonly number[], p: number): number | undefined {
  if (times.length === 0) {
    return undefined;
  }
  const sorted = times.toSorted((one, other) => one - other);
  return sorted[Math.ceil(p * sorted.length) - 1];
}

/** A line of the times: their count, median, 95th percentile and maximum; n/a for none. */
function summary(what: string, times: readonly number[]): string {
  const shown = (p: number): string => {
    const time = percentile(times, p);
    return time === undefined ? 'n/a' : `${time.toFixed(1)} ms`;
  };
  return (
    `${what}: ${times.length}, median ${shown(0.5)}, ` +
    `95th percentile ${shown(0.95)}, maximum ${shown(1)}`
  );
}

/** Adds the jobs, a few at a time, each of a scope of its own. */
async function enqueueAll(passes: Bench): Promise<void> {
  for (let first = 0; first < JOBS; first += ENQUEUED_AT_ONCE) {
    ending.signal.throwIfAborted();
    const count = Math.min(ENQUEUED_AT_ONCE, JOBS - first);
    await Promise.all(
      Array.from({ length: count }, (_, index) =>
        passes.queue.enqueue(database.job(KIND, `scope-${first + index}`)),
      ),
    );
  }
}

/**
 * The time of one pass, read around the pass alone. Throws when the pass has not returned within
 * PASS_LIMIT_MS, and with the abort's reason once the test has ended. Its timer and its listener
 * go with it, whatever ends it.
 */
async function timedPass(passes: Bench): Promise<number> {
  const { signal } = ending;
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = (): void => {};
  const cut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`a pass had not returned within ${PASS_LIMIT_MS} ms`)),
      PASS_LIMIT_MS,
    );
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const start = performance.now();
    await Promise.race([pass(passes.setup, passes.term), cut]);
    return performance.now() - start;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * One round: a filling pass takes the free places, then steady passes find them all taken while
 * the works wait at the round's gate; then the gate opens and the round's jobs end. A failed round
 * opens its gate and throws its own error, and afterEach waits for the ends.
 */
async function round(passes: Bench, held: { gate: Gate }): Promise<RoundTimes> {
  ending.signal.throwIfAborted();
  const made = gate();
  held.gate = made;
  openGate = made.open;
  const { term, claims } = passes;
  let times: RoundTimes;
  try {
    expect(term.inHand.size).toBe(0);
    const before = claims.length;
    const filling = await timedPass(passes);
    expect(term.inHand.size).toBe(AT_ONCE);
    const taken = claims.slice(before);
    expect(taken).toHaveLength(AT_ONCE);
    expect(taken).not.toContain(null);
    const filled = claims.length;
    const steady: number[] = [];
    for (let each = 0; each < STEADY_PASSES; each += 1) {
      steady.push(await timedPass(passes));
    }
    expect(term.inHand.size).toBe(AT_ONCE);
    expect(claims.slice(filled)).toEqual([]);
    times = { filling, steady };
  } finally {
    made.open();
  }
  await passes.settle();
  return times;
}

describe('a pass with a thousand jobs waiting', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('the median filling pass and the median steady pass stay under their limits', async () => {
    // The works pass the gate of the current round: each round makes its own.
    const held = { gate: gate() };
    const { kind } = countingKind(KIND, { pass: () => held.gate.pass() }, { role: 'junior' });
    const passes = passBench(database, [kind]);
    bench = passes;
    passes.setup.limits = async () => ({ junior: AT_ONCE });
    await enqueueAll(passes);
    ending.signal.throwIfAborted();
    await passes.startRun(database.workspaceId);

    const filling: number[] = [];
    const steady: number[] = [];
    for (let each = 0; each <= ROUNDS; each += 1) {
      const times = await round(passes, held);
      // The first round opens the pool's connections: its times are dropped.
      if (each > 0) {
        filling.push(times.filling);
        steady.push(...times.steady);
      }
    }

    console.log(summary('filling passes', filling));
    console.log(summary('steady passes', steady));
    expect(passes.faults).toEqual([]);
    expect(percentile(filling, 0.5), 'the median filling pass, in ms').toBeLessThan(
      FILLING_PASS_LIMIT_MS,
    );
    expect(percentile(steady, 0.5), 'the median steady pass, in ms').toBeLessThan(
      STEADY_PASS_LIMIT_MS,
    );
  });
});
