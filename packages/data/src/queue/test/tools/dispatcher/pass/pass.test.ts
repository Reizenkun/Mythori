import type { RunReport } from '@mythori/shared/types/runs.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { HubEvent } from '../../../../../events/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, jobRow, openQueueDatabase } from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  kindOf,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  runRow,
  until,
} from '../work-bench.ts';

const KIND = 'check';
const JOBS = 12;
// A short wait for the roles that wait. It starts when the pass asks for them, from a provider that
// never answers; the readings that answer do so before any timer runs.
const SHORT_ROLES_WAIT_MS = 50;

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

// Every job's run ends before the next test empties the tables.
afterEach(async () => {
  await bench?.settle();
  bench = undefined;
}, PASS_TEST_TIMEOUT_MS);

function benchOf(
  kinds: readonly JobKind[],
  timing?: Parameters<typeof passBench>[2],
): ReturnType<typeof passBench> {
  bench = passBench(database, kinds, timing);
  return bench;
}

async function enqueue(
  kind: string,
  scope: string,
  workspaceId = database.workspaceId,
): Promise<number> {
  return await queue.enqueue({ ...database.job(kind, scope), workspaceId });
}

/** The ids of the jobs the fleeting events of the type name, in order. */
function idsOf(heard: HubEvent[], type: 'job.started' | 'job.ended'): number[] {
  return heard
    .filter((event) => event.type === type)
    .map((event) => (event.payload as { id: number }).id);
}

/** The sum of a report's jobs by how they stand. */
function sumOf(report: RunReport): number {
  const { done, failed, stale, split, cancelled, waiting, running } = report;
  return done + failed + stale + split + cancelled + waiting + running;
}

describe('a pass', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('a started run does its jobs, each once, and ends with its report', async () => {
    const { kind, written } = countingKind(KIND);
    const { stored, passUntil, startRun } = benchOf([kind]);
    const ids: number[] = [];
    for (let scope = 0; scope < JOBS; scope += 1) {
      ids.push(await enqueue(KIND, `scope-${scope}`));
    }
    const run = await startRun(database.workspaceId);

    await passUntil(async () => (await runRow(db, run.id)).state === 'ended', 'the run to end');

    for (const id of ids) {
      expect(await jobRow(db, id)).toMatchObject({ status: 'done', runId: run.id });
      expect(written.get(id)).toBe(1);
    }
    const runEvents = stored.filter((event) => event.type.startsWith('run.'));
    expect(runEvents.map((event) => [event.type, event.payload])).toEqual([
      ['run.state', { runId: run.id, state: 'running' }],
      ['run.state', { runId: run.id, state: 'ended' }],
      ['run.report', { runId: run.id, report: expect.any(Object) }],
    ]);
    const { report } = (await runRow(db, run.id)) as { report: RunReport };
    expect(report).toMatchObject({ jobs: JOBS, done: JOBS });
    expect(sumOf(report)).toBe(report.jobs);
  });

  test('every job that starts ends, and neither is stored', async () => {
    const quick = countingKind(KIND);
    let entered = 0;
    const waitsForStop = kindOf('waits', async (context) => {
      entered += 1;
      await new Promise((resolve) => {
        context.signal.addEventListener('abort', resolve, { once: true });
      });
      throw context.signal.reason;
    });
    const { setup, term, control, stored, heard, passUntil, startRun } = benchOf([
      quick.kind,
      waitsForStop,
    ]);
    const quickIds = [await enqueue(KIND, 'scope-1'), await enqueue(KIND, 'scope-2')];
    await enqueue('waits', 'scope-1');
    await enqueue('waits', 'scope-2');
    const run = await startRun(database.workspaceId);
    await passUntil(
      () => entered === 2 && quickIds.every((id) => quick.written.has(id)),
      'the quick jobs to be done and the others to start',
    );

    await control.stop(database.workspaceId);
    await pass(setup, term);
    await until(() => term.inHand.size === 0, 'the stopped jobs to hand back', PASS_WAIT_MS);
    await pass(setup, term);

    expect((await runRow(db, run.id)).state).toBe('ended');
    const started = idsOf(heard, 'job.started');
    expect(started).toHaveLength(4);
    const byId = (first: number, second: number): number => first - second;
    expect(idsOf(heard, 'job.ended').toSorted(byId)).toEqual(started.toSorted(byId));
    const fleeting = stored.filter(
      (event) => event.type === 'job.started' || event.type === 'job.ended',
    );
    expect(fleeting).toEqual([]);
  });

  test('live runs that cannot be read are a fault, and nothing is claimed', async () => {
    const { setup, term, control, faults, claims, startRun } = benchOf([countingKind(KIND).kind]);
    const id = await enqueue(KIND, 'scope-1');
    await startRun(database.workspaceId);
    const error = new Error('the database is gone');
    setup.control = { ...control, live: () => Promise.reject(error) };

    await pass(setup, term);

    expect(faults).toEqual([expect.objectContaining({ where: 'pass', cause: error })]);
    expect(claims).toEqual([]);
    expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
  });

  test.each<{ case: string; answer: () => Promise<never>; reason: () => string }>([
    {
      case: 'fails',
      answer: () => Promise.reject(new Error('the roles could not be asked')),
      reason: () => 'the roles could not be asked',
    },
    {
      case: 'does not come in time',
      answer: () => new Promise(() => {}),
      reason: () =>
        `the waiting roles of workspace ${database.workspaceId} ` +
        `did not come within ${SHORT_ROLES_WAIT_MS} ms`,
    },
  ])(
    "of two running runs the first's reading of the waiting roles $case: one fault, that run is neither served nor ended, and the second is served",
    async ({ answer, reason }) => {
      const { setup, term, faults, claims, startRun } = benchOf([countingKind(KIND).kind], {
        limitsWaitMs: SHORT_ROLES_WAIT_MS,
      });
      setup.waiting = (workspaceId) =>
        workspaceId === database.workspaceId ? answer() : Promise.resolve([]);
      const looked: (string | undefined)[] = [];
      const { anyActive } = setup.queue;
      setup.queue = {
        ...setup.queue,
        anyActive: (filter) => {
          looked.push(filter.workspaceId);
          return anyActive(filter);
        },
      };
      const own = await enqueue(KIND, 'scope-1');
      const other = await enqueue(KIND, 'scope-1', database.otherWorkspaceId);
      const run = await startRun(database.workspaceId);
      await startRun(database.otherWorkspaceId);

      await pass(setup, term);

      const what = 'the roles that wait could not be read';
      const message = `run ${run.id} of workspace ${run.workspaceId}: ${what}: ${reason()}`;
      expect(faults).toStrictEqual([{ where: 'pass', message, cause: new Error(reason()) }]);
      expect(claims.filter((id) => id !== null)).toEqual([other]);
      expect(await jobRow(db, own)).toMatchObject({ status: 'queued', runId: null });
      // The look for jobs left, which would end the run, is not made for it either.
      expect(looked).not.toContain(run.workspaceId);
      expect((await runRow(db, run.id)).state).toBe('running');
    },
  );

  test('the waiting roles of a term are those of its last pass: the runs of an earlier one are gone', async () => {
    const { setup, term, faults, startRun } = benchOf([countingKind(KIND).kind]);
    setup.waiting = async () => ['junior'];
    // With no job left the first pass ends its run, so the second reads another.
    const first = await startRun(database.workspaceId);
    await pass(setup, term);
    expect([...term.waiting]).toEqual([[first.id, new Set(['junior'])]]);
    const second = await startRun(database.otherWorkspaceId);

    await pass(setup, term);

    expect([...term.waiting]).toEqual([[second.id, new Set(['junior'])]]);
    expect(faults).toEqual([]);
  });
});
