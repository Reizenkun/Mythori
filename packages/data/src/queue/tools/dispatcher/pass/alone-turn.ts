import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';
import type { JobFilter } from '../../../types/queue.ts';
import { ALONE_FROM_WORKER_DEATHS } from '../run-job.ts';
import { toldOf } from './call-limit.ts';
import { claimOne } from './claim-turn.ts';
import { withoutWaiting } from './waiting-roles.ts';

/** What the pass's part asks with: whether the pass goes on, and where a failure is told. */
interface AloneAsk {
  goesOn: () => boolean;
  onFailed: (run: Run, what: string, error: unknown) => void;
}

/** A run with the kinds its look names: at least one, as an empty list would name every kind. */
interface Look {
  run: Run;
  kinds: readonly string[];
}

/**
 * The first run, oldest first, for which a claim would find a job that must run alone, with the
 * filter that found it. 'none' when no run has one; 'stopped' when the pass was over before a
 * look, or a look failed, which is told and ends the looks.
 */
async function firstWithAlone(
  setup: PassSetup,
  looks: readonly Look[],
  ask: AloneAsk,
): Promise<{ run: Run; filter: JobFilter } | 'none' | 'stopped'> {
  for (const { run, kinds } of looks) {
    if (!ask.goesOn()) {
      return 'stopped';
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
 * no ordinary claim follows. A look leaves out the kinds whose role waits, as the pass read it for
 * the run, and a run with every kind left out is not looked at. A job found is claimed only when
 * nothing is in hand, for the run whose look found it, with the look's filter. It does not ask for
 * the workspace's limits: no limit is under 1, so with no place taken every registered kind has
 * one.
 */
export async function aloneTurn(
  setup: PassSetup,
  term: Term,
  running: readonly Run[],
  on: AloneAsk,
): Promise<boolean> {
  const names = setup.registry.names();
  if (names.length === 0) {
    return true;
  }
  if (term.slots.hasAlone()) {
    return false;
  }
  // Made at the call: a caller that changes its list while a look waits changes nothing here.
  const looks = running
    .map((run) => {
      const waiting = term.waiting.get(run.id) ?? new Set<string>();
      return { run, kinds: withoutWaiting(setup.registry, names, waiting) };
    })
    .filter(({ kinds }) => kinds.length > 0);
  const found = await firstWithAlone(setup, looks, on);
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
