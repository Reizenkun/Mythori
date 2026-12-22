import { reasonOf } from '../../../../errors/index.ts';
import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, RoleLimits, RoleOnTrial, Term } from '../../../types/dispatcher.ts';
import type { Claimed, JobFilter } from '../../../types/queue.ts';
import { announceLeft } from '../job-left.ts';
import { ALONE_FROM_WORKER_DEATHS, runJob } from '../run-job.ts';
import { toldOf } from './call-limit.ts';
import { typeWord } from './type-word.ts';
import { openRoles } from './waiting-roles.ts';

/** Marks limits that did not come within the wait: no answer of a provider can be it. */
const LATE = Symbol('late');

// The class of the failure a job falls back to when it cannot be handed back, as a run's does.
const INTERNAL = 'internal';

/**
 * The limits of the workspace, copied as they came, or LATE when they do not come within the
 * wait: a late answer is dropped. Throws when the answer is not an object, and throws on what its
 * copy throws.
 */
async function limitsWithin(
  setup: PassSetup,
  workspaceId: string,
  waitMs: number,
): Promise<RoleLimits | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), waitMs);
  });
  try {
    const limits: unknown = await Promise.race([setup.limits(workspaceId), late]);
    if (limits === LATE) {
      return LATE;
    }
    if (typeof limits !== 'object' || limits === null || Array.isArray(limits)) {
      throw new Error(
        `the limits of workspace ${workspaceId} are not an object: ${typeWord(limits)}`,
      );
    }
    // Copied: a provider that changes the object it gave does not change this pass's places.
    return { ...limits };
  } finally {
    clearTimeout(timer);
  }
}

/** The run's own abort in the term: made with its first job. */
function runAbortOf(term: Term, runId: number): AbortController {
  const made = term.runAborts.get(runId);
  if (made !== undefined) {
    return made;
  }
  const abort = new AbortController();
  term.runAborts.set(runId, abort);
  return abort;
}

/**
 * Starts the run of the claimed job, not awaited. The job holds its place until its run resolves,
 * and stays busy until then, or, when its work was given up, until that work ends. Each end asks
 * the loop for another pass. Throws, with nothing of the job kept, when its place cannot be taken.
 */
function start(setup: PassSetup, term: Term, claimed: Claimed, runId: number): void {
  const { job } = claimed;
  const kind = setup.registry.kind(job.kind);
  if (kind === undefined) {
    throw new Error(`job ${job.id} was claimed for kind ${job.kind}, which is not registered`);
  }
  // Taken first: when it throws, the job is not yet busy.
  term.slots.take(job, kind);
  const { busy, nudge } = setup;
  busy.add(job.id);
  const signal = AbortSignal.any([term.abort.signal, runAbortOf(term, runId).signal]);
  const shouldHandBack = (): boolean => term.runStates.get(runId) !== 'running';
  const running = runJob(setup.runner, { claimed, kind, signal, shouldHandBack });
  const ended = running.then(({ unheard }) => {
    term.slots.leave(job.id);
    term.inHand.delete(job.id);
    if (unheard === null) {
      busy.delete(job.id);
    } else {
      void unheard.then(() => {
        busy.delete(job.id);
        nudge();
      });
    }
    nudge();
  });
  term.inHand.set(job.id, ended);
}

/**
 * Hands back a claimed job whose run was not started. A hand-back that fails is a fault, and the
 * job is then failed to be tried again, whatever its attempts and with its count of worker deaths
 * kept, as a run's hand-back falls back; a failure that fails too is a second fault, and the job
 * stays running until its lease runs out. Either call, when it is late, is told and waited for.
 * Whatever they did, it is announced last that the job left work: a reader may have seen it running
 * since its claim. Never throws.
 */
async function handBackUnstarted(setup: PassSetup, claimed: Claimed): Promise<void> {
  // Copied before the first wait: the queue is given the claimed job itself.
  const { id, workspaceId, kind, scope } = claimed.job;
  try {
    await toldOf(setup, {
      what: `the hand-back of job ${id}, claimed and not started`,
      ask: () => setup.queue.handBack(claimed),
      jobId: id,
    });
  } catch (error) {
    setup.runner.onFault({
      where: 'pass',
      message: `job ${id} was not started and could not be handed back: ${reasonOf(error)}`,
      cause: error,
      jobId: id,
    });
    try {
      await toldOf(setup, {
        what: `the failure of job ${id}, claimed and not started`,
        ask: () => setup.queue.fail(claimed, INTERNAL, { retry: true, keepsWorkerDeaths: true }),
        jobId: id,
      });
    } catch (failError) {
      setup.runner.onFault({
        where: 'pass',
        message: `job ${id}: its failure could not be recorded either: ${reasonOf(failError)}`,
        cause: failError,
        jobId: id,
      });
    }
  }
  announceLeft(setup.runner, { id, workspaceId, kind, scope });
}

/**
 * One claim for the run with the filter, and the start of the job it gave. 'none': the claim found
 * no job. 'over': the pass was over when the claim answered; a job it gave is handed back without a
 * run. 'started' otherwise. Throws when the claim fails, and when the job's run cannot be started,
 * which hands the job back first.
 */
export async function claimOne(
  setup: PassSetup,
  term: Term,
  run: Run,
  ask: { filter: JobFilter; goesOn: () => boolean },
): Promise<'started' | 'none' | 'over'> {
  const { filter, goesOn } = ask;
  const claimed = await toldOf(setup, {
    what: `a claim for run ${run.id} of workspace ${run.workspaceId}`,
    ask: () => setup.queue.claim(setup.worker, filter, setup.runner.leaseMs, run.id),
  });
  if (claimed === null) {
    return 'none';
  }
  // Not started once the pass is over: a later term may have claimed the job again after a
  // return, and a run of this term would take it out of busy when it ends.
  if (!goesOn()) {
    await handBackUnstarted(setup, claimed);
    return 'over';
  }
  try {
    start(setup, term, claimed, run.id);
  } catch (error) {
    await handBackUnstarted(setup, claimed);
    throw error;
  }
  return 'started';
}

/** The limits, with one place for each role on trial. */
function limitsOnTrial(limits: RoleLimits, trials: readonly RoleOnTrial[]): RoleLimits {
  const narrowed: RoleLimits = { ...limits };
  for (const { field } of trials) {
    narrowed[field] = 1;
  }
  return narrowed;
}

/**
 * One round of a turn: a claim of the kinds that leaves out the jobs a role on trial lists, so that
 * its trial goes to a job whose call has not failed while its hold stands. When that claim finds
 * nothing and left such jobs out, one more, of those roles' kinds, that lets them in: a role with
 * no other job is tried by a listed one. Ends and throws as claimOne does.
 */
async function claimRound(
  setup: PassSetup,
  term: Term,
  run: Run,
  ask: { kinds: string[]; trials: readonly RoleOnTrial[]; goesOn: () => boolean },
): Promise<'started' | 'none' | 'over'> {
  const { kinds, trials, goesOn } = ask;
  const aside = new Map(trials.map(({ field, jobIds }) => [field, jobIds]));
  const listedOf = (name: string): readonly number[] => {
    const role = setup.registry.kind(name)?.role;
    return role === undefined ? [] : (aside.get(role) ?? []);
  };
  const claim = (of: string[], exceptIds: number[]): ReturnType<typeof claimOne> => {
    const { workspaceId } = run;
    const belowWorkerDeaths = ALONE_FROM_WORKER_DEATHS;
    const filter = { workspaceId, kinds: of, exceptIds, belowWorkerDeaths };
    return claimOne(setup, term, run, { filter, goesOn });
  };
  const listed = new Set(kinds.flatMap(listedOf));
  const claimed = await claim(kinds, [...setup.busy, ...listed]);
  if (claimed !== 'none' || listed.size === 0) {
    return claimed;
  }
  if (!goesOn()) {
    return 'over';
  }
  const letIn = kinds.filter((name) => listedOf(name).length > 0);
  return await claim(letIn, [...setup.busy]);
}

/**
 * One running run's claims in a pass: the jobs of its workspace, of the kinds that still have a
 * place under the workspace's limits, until a claim finds none, every place is taken, the pass is
 * over, or a job of the term has ended since the turn began: a place freed during the turn is
 * filled by the next pass, which that end asks for. Before each claim it reads the holds of the
 * roles and leaves out the kinds of those that wait; with every kind left out no claim is made. A
 * role whose hold no longer waits is on trial until the hold is gone: it has one place, whatever
 * its limit, and its listed jobs are claimed only when the claim without them finds none. It never
 * claims a job that must run alone. A job the claim gave when the pass turns out to be over is
 * handed back with no run: it takes no place and is not put into busy. Throws when the limits fail,
 * are not an object or do not come in time, when the holds of the roles cannot be read, when a claim
 * fails, and when a job's run cannot be started, which hands the job back first rather than leave it
 * running.
 */
export async function claimTurn(
  setup: PassSetup,
  term: Term,
  run: Run,
  goesOn: () => boolean,
): Promise<void> {
  const { workspaceId } = run;
  const { limitsWaitMs } = setup;
  const limits = await limitsWithin(setup, workspaceId, limitsWaitMs);
  if (limits === LATE) {
    throw new Error(
      `the limits of workspace ${workspaceId} did not come within ${limitsWaitMs} ms`,
    );
  }
  if (!goesOn()) {
    return;
  }
  const inHandBefore = term.slots.size();
  let started = 0;
  // Fewer in hand than the turn found and started: a job has ended since the turn began.
  while (term.slots.size() >= inHandBefore + started) {
    // The places are read before the reading's wait: jobs can only have left meanwhile, so no place
    // is taken twice.
    const free = term.slots.freeKinds(workspaceId, limits);
    if (free.length === 0) {
      return;
    }
    const open = await openRoles(setup, workspaceId, free);
    if (!goesOn()) {
      return;
    }
    const { trials } = open;
    const withPlace = new Set(term.slots.freeKinds(workspaceId, limitsOnTrial(limits, trials)));
    const kinds = open.kinds.filter((name) => withPlace.has(name));
    // An empty list of kinds would name every kind.
    if (kinds.length === 0) {
      return;
    }
    if ((await claimRound(setup, term, run, { kinds, trials, goesOn })) !== 'started') {
      return;
    }
    started += 1;
  }
}
