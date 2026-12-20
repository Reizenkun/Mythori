import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Run } from '../../../../../runs/index.ts';
import { STOP_MARGIN_MS } from '../../../../tools/dispatcher/timing.ts';
import type { Fault, Loop } from '../../../../types/dispatcher.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { Queue } from '../../../../types/queue.ts';
import { advance, endless, givenUpFault, kindOf, LIMIT_MS, standInClaimed } from '../work-bench.ts';
import { STAND_IN_TIMING, standInLock, standInLoop } from './loop-stand-ins.ts';

const { drainLimitMs } = STAND_IN_TIMING;

/** The longest a stop waits for the loop's end. */
const STOP_LIMIT = drainLimitMs + STOP_MARGIN_MS;

/** A running run of the stand-in job's workspace. */
const RUN: Run = {
  id: 7,
  workspaceId: standInClaimed().job.workspaceId,
  projectId: null,
  state: 'running',
  scope: null,
  startedBy: '00000000-0000-4000-8000-000000000003',
  startedAt: new Date(0),
  endedAt: null,
  report: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Asks the loop to stop; the function given back tells whether the stop has resolved. */
function stopOf(loop: Loop): () => boolean {
  let isStopped = false;
  void loop.stop().then(() => {
    isStopped = true;
  });
  return () => isStopped;
}

/** The stop's fault of a loop that had not ended within the stop's limit, doing what is given. */
function notEnded(doing: string): Fault {
  return {
    where: 'stop',
    message: `the loop had not ended ${STOP_LIMIT} ms after its stop: it was ${doing}`,
  };
}

/** A loop that leads on a stand-in lock of the script, settled after its start, and that lock. */
async function leading(
  script: Parameters<typeof standInLock>[0],
  more: Omit<Parameters<typeof standInLoop>[0], 'tries'> = {},
) {
  const held = standInLock(script);
  const made = standInLoop({ ...more, tries: [held] });
  await advance(0);
  expect(made.loop.isLeading()).toBe(true);
  return { ...made, held };
}

/**
 * A loop whose return of the jobs left running waits for the row's answer, on a stand-in lock with
 * the release given, settled once the return was called; that lock and the answer.
 */
async function returning(release: () => Promise<void>) {
  const answer = Promise.withResolvers<number>();
  const held = standInLock({ returnAbandoned: () => answer.promise, release });
  const made = standInLoop({ tries: [held] });
  await advance(0);
  expect(held.returns).toEqual([[]]);
  return { ...made, held, answer };
}

test('a stop while a try at the lead waits ends at its limit; the lock that comes later is given up', async () => {
  const taking = Promise.withResolvers<LeadLock | null>();
  const made = standInLoop({ tries: [() => taking.promise] });
  await advance(0);
  expect(made.takes()).toBe(1);

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(isStopped()).toBe(false);
  await advance(STOP_LIMIT - 1);
  expect(isStopped()).toBe(false);
  expect(made.faults).toEqual([]);
  await advance(1);
  expect(isStopped()).toBe(true);
  expect(made.faults).toEqual([notEnded('taking the lead')]);

  const held = standInLock();
  taking.resolve(held.lock);
  await advance(0);
  expect(held.releases()).toBe(1);
  expect(held.returns).toEqual([]);
  expect(made.lives()).toBe(0);
});

test('a release that rejects during the stop is told, and the stop resolves with no time moved', async () => {
  const failure = new Error('the connection broke');
  const made = await leading(
    { release: () => Promise.reject(failure) },
    { timing: { leadRetryMs: 600_000 } },
  );

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(isStopped()).toBe(true);
  expect(made.faults).toEqual([
    { where: 'lead', message: "the loop's cycle failed: the connection broke", cause: failure },
  ]);
});

test('a release that never answers holds the stop to its limit, and no later fault follows', async () => {
  const made = await leading({ release: () => new Promise<void>(() => {}) });

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(made.held.releases()).toBe(1);
  expect(isStopped()).toBe(false);
  await advance(STOP_LIMIT - 1);
  expect(isStopped()).toBe(false);
  expect(made.faults).toEqual([]);
  await advance(1);
  expect(isStopped()).toBe(true);
  expect(made.faults).toEqual([notEnded('giving the lead up')]);

  await advance(STOP_MARGIN_MS);
  expect(made.faults).toHaveLength(1);
  expect(made.held.releases()).toBe(1);
});

test('a stop past its limit during the return gives the lead up itself and tells its failure', async () => {
  const failure = new Error('the connection broke');
  const made = await returning(() => Promise.reject(failure));

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(isStopped()).toBe(false);
  expect(made.held.releases()).toBe(0);
  await advance(STOP_LIMIT - 1);
  expect(isStopped()).toBe(false);
  expect(made.faults).toEqual([]);
  await advance(1);
  expect(made.faults).toEqual([
    notEnded('returning the jobs left running'),
    {
      where: 'stop',
      message: 'the lead could not be given up: the connection broke',
      cause: failure,
    },
  ]);
  expect(isStopped()).toBe(true);

  made.answer.resolve(0);
  await advance(0);
  expect(made.lives()).toBe(0);
  expect(made.held.releases()).toBe(1);
  expect(made.faults).toHaveLength(2);
});

test("a release the stop waits for past its margin is told late, and its failure after the stop's end", async () => {
  const failure = new Error('the connection broke');
  const releasing = Promise.withResolvers<void>();
  const made = await returning(() => releasing.promise);
  const ended = notEnded('returning the jobs left running');

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(isStopped()).toBe(false);
  await advance(STOP_LIMIT - 1);
  expect(made.faults).toEqual([]);
  await advance(1);
  expect(made.faults).toEqual([ended]);
  expect(made.held.releases()).toBe(1);
  expect(isStopped()).toBe(false);

  await advance(STOP_MARGIN_MS - 1);
  expect(isStopped()).toBe(false);
  expect(made.faults).toEqual([ended]);
  await advance(1);
  const late = `the lead had not been given up ${STOP_MARGIN_MS} ms after the stop's limit`;
  expect(made.faults).toEqual([ended, { where: 'stop', message: late }]);
  expect(isStopped()).toBe(true);

  releasing.reject(failure);
  await advance(0);
  expect(made.faults).toEqual([
    ended,
    { where: 'stop', message: late },
    {
      where: 'stop',
      message: 'the lead could not be given up: the connection broke',
      cause: failure,
    },
  ]);
});

test('a pass that never returns holds the stop to the drain limit, and the lead is given up then', async () => {
  const made = await leading({}, { live: () => new Promise<Run[]>(() => {}) });
  expect(made.lives()).toBe(1);

  const isStopped = stopOf(made.loop);
  await advance(0);
  expect(isStopped()).toBe(false);
  expect(made.held.releases()).toBe(0);
  await advance(drainLimitMs - 1);
  expect(isStopped()).toBe(false);
  expect(made.held.releases()).toBe(0);
  expect(made.faults).toEqual([]);
  await advance(1);
  expect(made.faults).toEqual([
    { where: 'stop', message: `a pass had not returned ${drainLimitMs} ms after the stop` },
  ]);
  expect(made.held.releases()).toBe(1);
  expect(isStopped()).toBe(true);
});

test('a lost lead with a job that ignores its abort and a pass that never returns: the faults in order', async () => {
  // A claim for a run gives a job of that run.
  const stub = standInClaimed();
  const claimed = { ...stub, job: { ...stub.job, runId: RUN.id } };
  const work = vi.fn(endless);
  const live = vi
    .fn<() => Promise<Run[]>>()
    .mockResolvedValueOnce([RUN])
    .mockImplementation(() => new Promise<Run[]>(() => {}));
  const made = await leading(
    {},
    {
      live,
      queue: {
        claim: vi.fn<Queue['claim']>().mockResolvedValueOnce(claimed).mockResolvedValue(null),
        handBack: () => new Promise<boolean>(() => {}),
      },
      kinds: [kindOf(claimed.job.kind, work)],
      // The stand-in runner's limit, which the given-up fault of the bench names.
      timing: { abortLimitMs: LIMIT_MS },
    },
  );
  made.loop.nudge();
  await advance(0);
  expect(made.lives()).toBe(2);
  expect(work).toHaveBeenCalledTimes(1);

  made.loseLead('gone');
  await advance(0);
  const lost: Fault = { where: 'lead', message: 'the lead of the queue was lost: gone' };
  expect(made.faults).toEqual([lost]);

  await advance(LIMIT_MS - 1);
  expect(made.faults).toEqual([lost]);
  await advance(1);
  const givenUp = givenUpFault(claimed.job.id, new Error(lost.message));
  expect(made.faults).toEqual([lost, givenUp]);

  await advance(drainLimitMs - LIMIT_MS - 1);
  expect(made.faults).toEqual([lost, givenUp]);
  expect(made.held.releases()).toBe(0);
  await advance(1);
  const undrained =
    `1 jobs were still in hand ${drainLimitMs} ms after the lead was lost: ` +
    `${claimed.job.id}, and a pass had not returned`;
  expect(made.faults).toEqual([lost, givenUp, { where: 'lead', message: undrained }]);
  expect(made.held.releases()).toBe(1);
});
