import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { Fault, RoleLimits } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, jobRow, openQueueDatabase } from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  until,
} from '../work-bench.ts';

const KIND = 'check';

let database: QueueDatabase;
let db: Database;
// The queue the tests add their jobs through.
let queue: Queue;
let bench: ReturnType<typeof passBench> | undefined;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyWork(db);
});

// The jobs' runs are waited for before the next test empties the tables.
afterEach(async () => {
  await bench?.settle();
  bench = undefined;
}, PASS_TEST_TIMEOUT_MS);

function benchOf(kinds: readonly JobKind[]): ReturnType<typeof passBench> {
  bench = passBench(database, kinds);
  return bench;
}

async function enqueue(scope: string, workspaceId = database.workspaceId): Promise<number> {
  return await queue.enqueue({ ...database.job(KIND, scope), workspaceId });
}

/**
 * Passes once over two running runs with a job each, while the limits of the test's own workspace
 * come from the function given and the other workspace's are empty. Expects one fault of the pass,
 * naming the own run and its workspace, nothing claimed for that workspace, and the other run's
 * job done; gives that fault.
 */
async function passWithOwnLimits(ownLimits: () => Promise<RoleLimits>): Promise<Fault> {
  const { kind, written } = countingKind(KIND);
  const { setup, term, faults, claims, startRun } = benchOf([kind]);
  setup.limits = (workspaceId) =>
    workspaceId === database.workspaceId ? ownLimits() : Promise.resolve({});
  const own = await enqueue('scope-1');
  const other = await enqueue('scope-1', database.otherWorkspaceId);
  const run = await startRun(database.workspaceId);
  await startRun(database.otherWorkspaceId);

  await pass(setup, term);

  await until(() => written.has(other), "the other workspace's job to be done", PASS_WAIT_MS);
  expect(faults).toEqual([
    expect.objectContaining({
      where: 'pass',
      message: expect.stringContaining(`run ${run.id} of workspace ${database.workspaceId}`),
    }),
  ]);
  expect(claims).not.toContain(own);
  expect(await jobRow(db, own)).toMatchObject({ status: 'queued', runId: null });
  return faults[0] as Fault;
}

describe('limits that are not an object', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test.each<{ given: string; answer: unknown; word: string }>([
    { given: 'null', answer: null, word: 'null' },
    { given: 'undefined', answer: undefined, word: 'undefined' },
    { given: 'a string', answer: 'abc', word: 'string' },
    { given: 'a number', answer: 3, word: 'number' },
    { given: 'a symbol', answer: Symbol('limits'), word: 'symbol' },
    { given: 'an array', answer: [3, 3], word: 'an array' },
    { given: 'a function', answer: () => ({ junior: 3 }), word: 'function' },
  ])(
    'limits given as $given are a fault of their workspace, named by the kind of the value',
    async ({ answer, word }) => {
      const fault = await passWithOwnLimits(async () => answer as RoleLimits);

      expect(fault.message).toMatch(new RegExp(`are not an object: ${word}$`));
    },
  );

  test("limits whose getter throws are a fault of their workspace, with the getter's error", async () => {
    const error = new Error('the setting could not be read');
    const limits = Object.defineProperty({}, 'not a role', {
      enumerable: true,
      get: () => {
        throw error;
      },
    });

    const fault = await passWithOwnLimits(async () => limits);

    expect(fault.cause).toBe(error);
  });

  test('limits whose keys cannot be read are a fault of their workspace, with the error', async () => {
    const error = new Error('the keys of the settings could not be read');
    const limits = new Proxy(
      {},
      {
        ownKeys: () => {
          throw error;
        },
      },
    );

    const fault = await passWithOwnLimits(async () => limits);

    expect(fault.cause).toBe(error);
  });

  test('a provider that throws instead of giving a promise is a fault of its workspace', async () => {
    const error = new Error('the settings are not there');

    const fault = await passWithOwnLimits(() => {
      throw error;
    });

    expect(fault.cause).toBe(error);
  });
});
