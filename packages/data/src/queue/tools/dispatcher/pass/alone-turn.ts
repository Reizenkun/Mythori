import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';
import type { JobFilter } from '../../../types/queue.ts';
import { ALONE_FROM_WORKER_DEATHS } from '../run-job.ts';
import { toldOf } from './call-limit.ts';
import { claimOne } from './claim-turn.ts';
import { openKinds } from './waiting-roles.ts';

/** What the pass's part asks with: whether the pass goes on, and where a failure is told. */
interface AloneAsk {
  goesOn: () => boolean;
  onFailed: (run: Run, what: string, error: unknown) => void;
}

/**
 * The first run, oldest first, for which a claim would find a job that must run alone, with the
 * filter that found it. 'none' when no run has one; 'stopped' when the pass was over before a
 * look, or a look failed, which is told and ends the looks. A run whose waiting roles cannot be
 * read is told and not looked at.
 */
async function firstWithAlone(
  setup: PassSetup,
  running: readonly Run[],
  names: readonly string[],
  ask: AloneAsk,
): Promise<{ run: Run; filter: JobFilter } | 'none' | 'stopped'> {
  // Copied at the call: a caller that changes its list while a look waits changes nothing here.
  for (const run of [...running]) {
    if (!ask.goesOn()) {
      return 'stopped';
    }
    let kinds: string[];
    try {
      kinds = await openKinds(setup, run.workspaceId, names);
    } catch (error) {
      ask.onFailed(run, 'the roles that wait could not be read', error);
      continue;
    }
    if (!ask.goesOn()) {
      return 'stopped';
    }
    // An empty list of kinds would name every kind.
    if (kinds.length === 0) {
      continue;
    }
    const filter: JobFilter = {
      workspaceId: run.workspaceId,
      kinds,
      exceptIds: [...setup.busy],
      minWorkerDeaths: ALONE_FROM_WORKER_DEATHS,
    };
    try {
      const isFound = await toldOf(setup, {
        what:
          'the look for a job that must run alone of ' +
          `run ${run.id} of workspace ${run.workspaceId}`,
        ask: () => setup.queue.anyClaimable(filter),
      });
      if (isFound) {
        return { run, filter };
      }
    } catch (error) {
      ask.onFailed(run, 'the look for a job that must run alone failed', error);
      return 'stopped';
    }
  }
  return 'none';
}

/**
 * The pass's part for the jobs that must run alone, before its ordinary claims. Answers whether the
 * ordinary claims may follow. Never rejects: a look or a claim that fails is told through onFailed
 * with its run, and no ordinary claim follows. With no kind registered it looks for nothing: an
 * empty list of kinds would name every kind. While such a job is in hand it looks for nothing and
 * no ordinary claim follows. Before each look it reads the roles that wait of that run's workspace
 * and leaves their kinds out; a run with every kind left out is not looked at. A reading that fails
 * is told through onFailed with its run, that run is not looked at, and the looks of the others go
 * on. A job found is claimed only when nothing is in hand, for the run whose look found it, with the
 * look's filter. It does not ask for the workspace's limits: no limit is under 1, so with no place
 * taken every registered kind has one.
 */
export async function aloneTurn(
  setup: PassSetup,
  term: Term,
  running: readonly Run[],
  on: AloneAsk,
): Promise<boolean> {
  const names = [...setup.registry.names()];
  if (names.length === 0) {
    return true;
  }
  if (term.slots.hasAlone()) {
    return false;
  }
  const found = await firstWithAlone(setup, running, names, on);
  if (found === 'none') {
    return true;
  }
  // The places are read after the look's wait and before the claim, with no wait between. Passes
  // do not overlap, so jobs can only have left meanwhile.
  if (found === 'stopped' || !on.goesOn() || term.slots.size() > 0) {
    return false;
  }
  try {
    await claimOne(setup, term, found.run, { filter: found.filter, goesOn: on.goesOn });
  } catch (error) {
    on.onFailed(found.run, 'its turn to claim failed', error);
  }
  return false;
}
