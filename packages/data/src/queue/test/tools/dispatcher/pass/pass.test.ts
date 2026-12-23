import type { RunReport } from '@mythori/shared/types/runs.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../../../database/index.ts';
import type { HubEvent } from '../../../../../events/index.ts';
import type { Run } from '../../../../../runs/index.ts';
import {
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../../test-database/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { pass } from '../../../../tools/dispatcher/pass/pass.ts';
import type { RoleWait } from '../../../../types/dispatcher.ts';
import type { JobKind, JobOutcome } from '../../../../types/kinds.ts';
import type { JobFilter, Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { closeQueueDatabase, jobRow, openQueueDatabase } from '../../../queue-database.ts';
import {
  countingKind,
  emptyWork,
  gate,
  kindOf,
  PASS_TEST_TIMEOUT_MS,
  PASS_WAIT_MS,
  passBench,
  runRow,
  until,
  waitOf,
} from '../work-bench.ts';

const KIND = 'check';
const JOBS = 12;
// A short wait for the roles that wait. It starts when the pass asks for them, from a provider that
// never answers; the readings that answer do so before any timer runs.
const SHORT_ROLES_WAIT_MS = 50;
// The claims one pass may ask for where jobs come back at once: well over its two places.
const CLAIMS_AT_MOST = 5;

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
}, TEST_ROWS_TIMEOUT_MS);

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
      const { kind } = countingKind(KIND, undefined, { role: 'junior' });
      const { setup, term, faults, claims, startRun } = benchOf([kind], {
        limitsWaitMs: SHORT_ROLES_WAIT_MS,
      });
      setup.waiting = (workspaceId) =>
        workspaceId === database.workspaceId ? answer() : Promise.resolve([]);
      const searched: JobFilter['workspaceId'][] = [];
      const looked: JobFilter['workspaceId'][] = [];
      const { anyClaimable, anyActive } = setup.queue;
      setup.queue = {
        ...setup.queue,
        anyClaimable: (filter) => {
          searched.push(filter.workspaceId);
          return anyClaimable(filter);
        },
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
      expect(searched).toEqual([database.otherWorkspaceId]);
      expect(taken(claims)).toEqual([other]);
      expect(await jobRow(db, own)).toMatchObject({ status: 'queued', runId: null });
      // The look for jobs left, which would end the run, is not made for it either.
      expect(looked).not.toContain(run.workspaceId);
      expect((await runRow(db, run.id)).state).toBe('running');
    },
  );
});

/**
 * Logs what a pass of the bench asks from now on, in order: 'read' for each reading of the roles
 * that wait, which answers what waiting gives, 'look' for each look for a job that must run alone,
 * and 'claim' with its kinds for each claim. onClaimed is called once a claim has its answer.
 */
function logged(
  { setup }: ReturnType<typeof passBench>,
  waiting: () => RoleWait[],
  onClaimed: () => void = () => {},
): string[] {
  const log: string[] = [];
  setup.waiting = async () => {
    log.push('read');
    return waiting();
  };
  const { anyClaimable, claim } = setup.queue;
  setup.queue = {
    ...setup.queue,
    anyClaimable: (filter) => {
      log.push('look');
      return anyClaimable(filter);
    },
    claim: async (worker, filter, leaseMs, runId) => {
      log.push(`claim ${filter.kinds?.join()}`);
      const claimed = await claim(worker, filter, leaseMs, runId);
      onClaimed();
      return claimed;
    },
  };
  return log;
}

/** The ids the claims gave, in order, without the claims that found none. */
function taken(claims: readonly (number | null)[]): number[] {
  return claims.filter((id) => id !== null);
}

async function stateOf(run: Run): Promise<Run['state']> {
  return (await runRow(db, run.id)).state;
}

describe('a pass while a role begins to wait', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test('a role that waits from the first claim on is claimed no more in that pass, and the other role fills its places', async () => {
    const held = gate();
    try {
      const junior = countingKind('for junior', held, { role: 'junior' });
      const middle = countingKind('for middle', held, { role: 'middle' });
      const made = benchOf([junior.kind, middle.kind]);
      const { setup, term, faults, claims, startRun } = made;
      let isHeld = false;
      const log = logged(
        made,
        () => (isHeld ? [waitOf('junior')] : []),
        () => {
          isHeld = true;
        },
      );
      const ofJunior: number[] = [];
      for (const scope of ['scope-1', 'scope-2', 'scope-3']) {
        ofJunior.push(await enqueue('for junior', scope));
      }
      const ofMiddle = [
        await enqueue('for middle', 'scope-1'),
        await enqueue('for middle', 'scope-2'),
      ];
      await startRun(database.workspaceId);

      await pass(setup, term);

      expect(log).toEqual([
        'read',
        'look',
        'read',
        'claim for junior,for middle',
        'read',
        'claim for middle',
        'read',
        'claim for middle',
        'read',
      ]);
      expect(claims).toEqual([ofJunior[0], ...ofMiddle]);
      for (const id of ofJunior.slice(1)) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts: 0 });
      }
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test('while every place is taken the claim turn reads nothing', async () => {
    const held = gate();
    try {
      const made = benchOf([countingKind(KIND, held, { role: 'junior' }).kind]);
      const { setup, term, faults, claims, startRun } = made;
      const log = logged(made, () => []);
      const ids: number[] = [];
      for (const scope of ['scope-1', 'scope-2', 'scope-3']) {
        ids.push(await enqueue(KIND, scope));
      }
      await startRun(database.workspaceId);
      await pass(setup, term);
      expect(claims).toEqual(ids.slice(0, 2));
      log.length = 0;

      await pass(setup, term);

      expect(log).toEqual(['read', 'look']);
      expect(faults).toEqual([]);
    } finally {
      held.open();
    }
  });

  test("a role that waits from the second run's limits on is seen by that run's claim", async () => {
    const { setup, term, faults, claims, startRun, settle } = benchOf([
      countingKind(KIND, undefined, { role: 'junior' }).kind,
    ]);
    const other = database.otherWorkspaceId;
    let isHeld = false;
    setup.limits = async (workspaceId) => {
      if (workspaceId === other) {
        isHeld = true;
      }
      return {};
    };
    setup.waiting = async (workspaceId) =>
      isHeld && workspaceId === other ? [waitOf('junior')] : [];
    const served = await enqueue(KIND, 'scope-1');
    const waiting = await enqueue(KIND, 'scope-1', other);
    await startRun(database.workspaceId);
    const second = await startRun(other);

    await pass(setup, term);
    await settle();

    expect(taken(claims)).toEqual([served]);
    expect(await jobRow(db, waiting)).toMatchObject({ status: 'queued', attempts: 0, runId: null });
    expect(await stateOf(second)).toBe('running');
    expect(faults).toEqual([]);
  });

  test("a role that waits from the first run's look on is left out of the second run's look", async () => {
    const { setup, term, faults, startRun } = benchOf([
      countingKind('for junior', undefined, { role: 'junior' }).kind,
      countingKind('for middle', undefined, { role: 'middle' }).kind,
    ]);
    const other = database.otherWorkspaceId;
    let isHeld = false;
    setup.waiting = async (workspaceId) =>
      isHeld && workspaceId === other ? [waitOf('junior')] : [];
    const looks: [JobFilter['workspaceId'], JobFilter['kinds']][] = [];
    const { anyClaimable } = setup.queue;
    setup.queue = {
      ...setup.queue,
      anyClaimable: (filter) => {
        looks.push([filter.workspaceId, filter.kinds]);
        isHeld = true;
        return anyClaimable(filter);
      },
    };
    await startRun(database.workspaceId);
    await startRun(other);

    await pass(setup, term);

    expect(looks).toEqual([
      [database.workspaceId, ['for junior', 'for middle']],
      [other, ['for middle']],
    ]);
    expect(faults).toEqual([]);
  });

  test.each([
    { at: 1, reading: "before the first run's look", looks: 0 },
    { at: 2, reading: "before the second run's look", looks: 1 },
    { at: 3, reading: "before the first run's claim", looks: 2 },
  ])(
    'a lead lost during the reading $reading: nothing is asked after it, and no run is ended',
    async ({ at, looks }) => {
      const { setup, term, lead, faults, claims, startRun } = benchOf([
        countingKind(KIND, undefined, { role: 'junior' }).kind,
      ]);
      let readings = 0;
      setup.waiting = async () => {
        readings += 1;
        if (readings === at) {
          lead.isLeading = false;
        }
        return [];
      };
      let looked = 0;
      const { anyClaimable } = setup.queue;
      setup.queue = {
        ...setup.queue,
        anyClaimable: (filter) => {
          looked += 1;
          return anyClaimable(filter);
        },
      };
      const ids = [
        await enqueue(KIND, 'scope-1'),
        await enqueue(KIND, 'scope-1', database.otherWorkspaceId),
      ];
      const running = [
        await startRun(database.workspaceId),
        await startRun(database.otherWorkspaceId),
      ];

      await pass(setup, term);

      expect(readings).toBe(at);
      expect(looked).toBe(looks);
      expect(claims).toEqual([]);
      for (const id of ids) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'queued' });
      }
      for (const run of running) {
        expect(await stateOf(run)).toBe('running');
      }
      expect(faults).toEqual([]);
    },
  );

  test('a reading that fails before a claim is one fault: that run is neither served nor ended, and the next is served', async () => {
    const { setup, term, faults, claims, startRun, settle } = benchOf([
      countingKind(KIND, undefined, { role: 'junior' }).kind,
    ]);
    const error = new Error('the roles could not be asked');
    let readings = 0;
    setup.waiting = async (workspaceId) => {
      if (workspaceId === database.workspaceId) {
        readings += 1;
        // The first is before the look, the second before the claim.
        if (readings === 2) {
          throw error;
        }
      }
      return [];
    };
    const looked: JobFilter['workspaceId'][] = [];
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
    await settle();

    const message = `run ${run.id} of workspace ${run.workspaceId}: its turn to claim failed: ${error.message}`;
    expect(faults).toStrictEqual([{ where: 'pass', message, cause: error }]);
    expect(taken(claims)).toEqual([other]);
    expect(await jobRow(db, own)).toMatchObject({ status: 'queued' });
    expect(looked).not.toContain(run.workspaceId);
    expect(await stateOf(run)).toBe('running');
  });
});

describe('a pass and a job that comes back', { timeout: PASS_TEST_TIMEOUT_MS }, () => {
  test.each<{ how: string; outcome: JobOutcome; attempts: number }>([
    { how: 'handed back', outcome: { kind: 'handBack' }, attempts: 0 },
    { how: 'failed', outcome: { kind: 'failed', errorClass: 'broken' }, attempts: 1 },
  ])(
    'jobs $how at once are not claimed again in that pass: it claims for the places free when its turn began, and the next pass fills them again',
    async ({ outcome, attempts }) => {
      const made = benchOf([kindOf(KIND, async () => outcome)]);
      const { setup, term, faults, claims, startRun, settle } = made;
      const { claim } = setup.queue;
      let calls = 0;
      setup.queue = {
        ...setup.queue,
        claim: async (...args) => {
          calls += 1;
          // A pass that goes on without end fails here and not at the test's timeout.
          if (calls > CLAIMS_AT_MOST) {
            throw new Error('the pass claimed more often than it has places');
          }
          // Every job claimed so far has ended, and is written back, before the next claim.
          await settle();
          return await claim(...args);
        },
      };
      const first = await enqueue(KIND, 'scope-1');
      const second = await enqueue(KIND, 'scope-2');
      const third = await enqueue(KIND, 'scope-3');
      await startRun(database.workspaceId);

      await pass(setup, term);
      await settle();

      expect(claims).toEqual([first, second]);
      expect(await jobRow(db, third)).toMatchObject({ status: 'queued', attempts: 0 });
      for (const id of [first, second]) {
        expect(await jobRow(db, id)).toMatchObject({ status: 'queued', attempts });
      }
      expect(faults).toEqual([]);

      calls = 0;
      await pass(setup, term);
      await settle();

      expect(claims).toEqual([first, second, first, second]);
      expect(faults).toEqual([]);
    },
  );
});
