import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import type { Loop, Term } from '../../../../types/dispatcher.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, openQueueDatabase } from '../../../queue-database.ts';
import { countingKind, emptyWork, PASS_WAIT_MS, until } from '../work-bench.ts';
import { LOOP_TEST_TIMEOUT_MS, loopBench, takenLead } from './loop-bench.ts';

// Every term the loop makes, the last made last.
const recorded = vi.hoisted(() => ({ terms: [] as Term[] }));

vi.mock('../../../../tools/dispatcher/pass/pass.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../tools/dispatcher/pass/pass.ts')>();
  return {
    ...actual,
    newTerm: (...args: Parameters<typeof actual.newTerm>): Term => {
      const term = actual.newTerm(...args);
      recorded.terms.push(term);
      return term;
    },
  };
});

const KIND = 'check';
// Ids no job has, for the runs the test puts into a term.
const BROKEN_ID = 900_001;
const PENDING_ID = 900_002;
// A short drain limit, made to run out by a run that never ends. It starts when the guard of the
// failed cycle begins to wait.
const SHORT_DRAIN_MS = 300;
// A rest between passes no test outlives: a pass after the first comes only when asked for.
const ENDLESS_REST_MS = 600_000;
// The short limit on a work after its abort that the row of the outlasted drain uses.
const SHORT_ABORT_LIMIT_MS = 50;

let database: QueueDatabase;
let bench: ReturnType<typeof loopBench> | undefined;

beforeAll(async () => {
  database = await openQueueDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  recorded.terms.length = 0;
  await emptyWork(database.db);
}, TEST_ROWS_TIMEOUT_MS);

// Every loop stops before the next test empties the tables.
afterEach(async () => {
  await bench?.stopAll();
  bench = undefined;
}, LOOP_TEST_TIMEOUT_MS);

/** A loop on a new bench once it leads, and the term it leads in. */
async function leading(
  more?: Parameters<typeof loopBench>[2],
): Promise<{ made: ReturnType<typeof loopBench>; loop: Loop; term: Term }> {
  const made = loopBench(database, [countingKind(KIND).kind], more);
  bench = made;
  const loop = made.start();
  await until(() => loop.isLeading(), 'the loop to lead', PASS_WAIT_MS);
  const term = recorded.terms.at(-1);
  if (term === undefined) {
    throw new Error('the loop made no term');
  }
  return { made, loop, term };
}

/** Puts into the term a run that has rejected with the error, under BROKEN_ID. */
function putBrokenRun(term: Term, error: Error): void {
  const run = Promise.withResolvers<void>();
  run.promise.catch(() => {});
  term.inHand.set(BROKEN_ID, run.promise);
  run.reject(error);
}

/** The faults of a failed cycle whose broken run rejected with the error. */
function brokenFaults(error: Error) {
  return [
    { where: 'lead', message: "the loop's cycle failed: broken run", cause: error },
    {
      where: 'job',
      message: `job ${BROKEN_ID}: its run rejected: broken run`,
      cause: error,
      jobId: BROKEN_ID,
    },
  ];
}

describe('the guard of a failed cycle', { timeout: LOOP_TEST_TIMEOUT_MS }, () => {
  test('a run that rejected is a fault with its job, and the lead is given up', async () => {
    const { made, loop, term } = await leading();
    const error = new Error('broken run');
    putBrokenRun(term, error);

    await loop.stop();

    expect(made.faults).toEqual(brokenFaults(error));
    const lead = await takenLead(made.queue);
    await lead.release();
  });

  test('beside a run that has not ended, the lead is given up once that run ends', async () => {
    const { made, loop, term } = await leading();
    const error = new Error('broken run');
    const pending = Promise.withResolvers<void>();
    const taken: LeadLock[] = [];
    try {
      putBrokenRun(term, error);
      term.inHand.set(PENDING_ID, pending.promise);
      const stopping = loop.stop();
      await until(
        () => made.faults.some((fault) => fault.jobId === BROKEN_ID),
        'the broken run to be told',
        PASS_WAIT_MS,
      );

      // Taken by hand rather than by takenLead, so that a lead taken here is released below.
      const early = await made.queue.takeLead(() => {});
      if (early !== null) {
        taken.push(early);
      }
      expect(early).toBeNull();

      pending.resolve();
      await stopping;

      taken.push(await takenLead(made.queue));
      expect(made.faults).toEqual(brokenFaults(error));
    } finally {
      pending.resolve();
      await Promise.all(taken.map((lead) => lead.release()));
    }
  });

  test('beside a run that never ends, only that run is named as still in hand', async () => {
    const { made, loop, term } = await leading({
      timing: {
        drainLimitMs: SHORT_DRAIN_MS,
        abortLimitMs: SHORT_ABORT_LIMIT_MS,
        lookAgainMs: ENDLESS_REST_MS,
      },
    });
    // No pass is out when the stop comes, or the stop's own drain would wait for it under the short
    // limit: with no run, a pass returns once its read of the live runs is answered, and the next
    // one waits for a nudge.
    await until(() => made.reads() === made.passes(), 'the pass to return', PASS_WAIT_MS);
    const error = new Error('broken run');
    putBrokenRun(term, error);
    term.inHand.set(PENDING_ID, new Promise<void>(() => {}));

    await loop.stop();

    const message = `1 jobs were still in hand ${SHORT_DRAIN_MS} ms after the cycle failed: ${PENDING_ID}`;
    expect(made.faults).toEqual([...brokenFaults(error), { where: 'stop', message }]);
  });
});
