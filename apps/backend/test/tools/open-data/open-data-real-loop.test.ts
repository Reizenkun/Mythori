import { setTimeout as delay } from 'node:timers/promises';
import type { Loop } from '@mythori/data/queue/index.ts';
import { startLoop } from '@mythori/data/queue/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { dataOpener, LOOP_STOP_LIMIT_MS } from '../../../src/tools/open-data/open-data.ts';
import {
  DATABASE_CLOSE_LIMIT_MS,
  runStop,
  STOP_NOT_IN_ORDER_EXIT_CODE,
  STOPPED_NOT_IN_ORDER_LINE,
} from '../../../src/tools/stop.ts';
import { addJob, heldKind, statusOf } from '../../app/progress-jobs.ts';

// The loop's lead, its first pass and its claim, none of which the test controls.
const JOB_START_WAIT_MS = 30_000;
// The hand-back's own write once the gate is open, and the end of the job's run.
const HAND_BACK_WAIT_MS = 30_000;
const POLL_MS = 10;
// How long the loop waits at a stop for its jobs: short, and the hand-back held at the gate
// outlasts it however long the machine takes.
const DRAIN_LIMIT_MS = 300;
// How long a work may take to hear its abort. The test's kind looks every 10 ms.
const ABORT_LIMIT_MS = 50;
const TEST_LIMIT_MS =
  JOB_START_WAIT_MS + LOOP_STOP_LIMIT_MS + DATABASE_CLOSE_LIMIT_MS + HAND_BACK_WAIT_MS + 10_000;
// The loop's own stop, about 20 s at most with the drain limit above, and the wait for its jobs.
const CLEANUP_LIMIT_MS = 60_000;

let database: TestDatabase;
// The loop the test started: afterEach stops it, also when the test failed before its own stop.
let loop: Loop | undefined;
// What the hand-backs wait for before they reach the queue, and whether one has come to it.
let gate = Promise.withResolvers<void>();
let isHandBackEntered = false;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(() => {
  loop = undefined;
  gate = Promise.withResolvers<void>();
  isHandBackEntered = false;
});

afterEach(async () => {
  gate.resolve();
  await loop?.stop();
  await until(() => (loop?.inHand() ?? []).length === 0, 'no job in hand', HAND_BACK_WAIT_MS);
}, CLEANUP_LIMIT_MS);

/** Resolves once the check holds; throws with what did not come when the limit passes first. */
async function until(check: () => boolean, what: string, limitMs: number): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!check()) {
    if (performance.now() >= deadline) {
      throw new Error(`waited ${limitMs} ms for ${what}`);
    }
    await delay(POLL_MS);
  }
}

/**
 * The open data over the test database, with the real loop on it. Two things of the loop are the
 * test's: its hand-backs wait at the gate, and it waits at a stop for its jobs a short time only.
 */
function openerOf(kind: ReturnType<typeof heldKind>['kind'], journal: string[]) {
  const { db, userId, workspaceId } = database;
  return dataOpener({
    // Its close leaves the test database open: the file closes it.
    open: async () => ({ db, account: { userId, workspaceId }, close: async () => undefined }),
    removeOldEvents: async () => undefined,
    startLoop: (setup) => {
      const { queue } = setup;
      loop = startLoop({
        ...setup,
        queue: {
          ...queue,
          handBack: async (claimed, usage) => {
            isHandBackEntered = true;
            await gate.promise;
            return await queue.handBack(claimed, usage);
          },
        },
        timing: { drainLimitMs: DRAIN_LIMIT_MS, abortLimitMs: ABORT_LIMIT_MS },
      });
      return loop;
    },
    kinds: [kind],
    limits: async () => ({ junior: 1 }),
    waiting: async () => [],
    journal: (text) => {
      journal.push(text);
    },
  });
}

describe('the stop of the open data with a real loop', { timeout: TEST_LIMIT_MS }, () => {
  test('a real loop whose wait for a job runs out: the stop is not in order, and the job is named before the step of the database ends', async () => {
    const { kind, signals } = heldKind();
    const journal: string[] = [];
    const { userId, workspaceId, dataFolder } = database;
    const data = await openerOf(kind, journal)({ dataFolder, onLog: () => undefined });
    const job = await addJob(database, 'scope-1');
    await data.control.start({ workspaceId, startedBy: userId });
    loop?.nudge();
    await until(() => signals.length === 1, 'the job to start', JOB_START_WAIT_MS);
    expect(journal).toEqual([]);

    const steps = [
      { name: "the queue's loop", limitMs: LOOP_STOP_LIMIT_MS, run: () => data.stopLoop() },
      { name: 'the database', limitMs: DATABASE_CLOSE_LIMIT_MS, run: () => data.close() },
    ];
    const end = await runStop(steps, (text) => {
      journal.push(text);
    });

    const left = `1 jobs still in hand: ${job.id}`;
    // The second line is the end of the loop itself, not of the step's limit.
    const lines = [
      expect.stringContaining(
        `1 jobs were still in hand ${DRAIN_LIMIT_MS} ms after the stop: ${job.id}`,
      ),
      `backend: stop: the queue's loop failed: it stopped with ${left}\n`,
      `backend: the queue's loop stopped with ${left}; the database is closed under them\n`,
      'backend: stop: the database is closed\n',
    ];
    expect({ ...end, journal }).toEqual({
      exitCode: STOP_NOT_IN_ORDER_EXIT_CODE,
      lastLine: STOPPED_NOT_IN_ORDER_LINE,
      journal: lines,
    });
    expect(isHandBackEntered).toBe(true);
    expect(await statusOf(database, job)).toBe('running');

    gate.resolve();
    await until(() => loop?.inHand().length === 0, 'the hand-back to end', HAND_BACK_WAIT_MS);
    expect(await statusOf(database, job)).toBe('queued');
    expect(journal).toEqual(lines);
  });
});
