import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, RoleOnTrial, Term } from '../../../types/dispatcher.ts';
import type { JobFilter } from '../../../types/queue.ts';
import { ALONE_FROM_WORKER_DEATHS } from '../run-job.ts';
import { toldOf } from './call-limit.ts';
import { claimOne } from './claim-turn.ts';
import { openRoles } from './waiting-roles.ts';

/** What the pass's part asks with: whether the pass goes on, and where a failure is told. */
interface AloneAsk {
  goesOn: () => boolean;
  onFailed: (run: Run, what: string, error: unknown) => void;
}

/** A role on trial that lists jobs and has kinds among those asked about. */
interface Listing {
  field: ModelField;
  kinds: string[];
  jobIds: readonly number[];
}

/** The listing roles of the trials, in their order. */
function listingsOf(
  setup: PassSetup,
  { kinds, trials }: { kinds: readonly string[]; trials: readonly RoleOnTrial[] },
): Listing[] {
  return trials
    .map(({ field, jobIds }) => ({
      field,
      kinds: kinds.filter((name) => setup.registry.kind(name)?.role === field),
      jobIds,
    }))
    .filter((listing) => listing.kinds.length > 0 && listing.jobIds.length > 0);
}

/** One look for the run, told when it is late; `role` names the role whose other job is looked for. */
function look(setup: PassSetup, run: Run, filter: JobFilter, role?: ModelField): Promise<boolean> {
  const sought = role === undefined ? 'a job that must run alone' : `another job of role ${role}`;
  return toldOf(setup, {
    what: `the look for ${sought} of run ${run.id} of workspace ${run.workspaceId}`,
    ask: () => setup.queue.anyClaimable(filter),
  });
}

/**
 * The listing roles that have another job to claim at the look: one of their kinds that is not
 * listed and not in busy, of any count of worker deaths. 'stopped' when the pass was over before
 * a look. Throws what a look throws.
 */
async function withAnother(
  setup: PassSetup,
  run: Run,
  listings: readonly Listing[],
  goesOn: () => boolean,
): Promise<Listing[] | 'stopped'> {
  const { workspaceId } = run;
  const having: Listing[] = [];
  for (const listing of listings) {
    if (!goesOn()) {
      return 'stopped';
    }
    const { field, kinds, jobIds } = listing;
    const filter: JobFilter = { workspaceId, kinds, exceptIds: [...setup.busy, ...jobIds] };
    if (await look(setup, run, filter, field)) {
      having.push(listing);
    }
  }
  return having;
}

/**
 * The filter by which a claim would find a job that must run alone for the run; null when the
 * run has none; 'stopped' when the pass was over before a look. Throws what a look throws.
 */
async function aloneFilter(
  setup: PassSetup,
  run: Run,
  open: { kinds: string[]; trials: readonly RoleOnTrial[] },
  goesOn: () => boolean,
): Promise<JobFilter | null | 'stopped'> {
  const filterOf = (kinds: string[], listed: readonly number[]): JobFilter => ({
    workspaceId: run.workspaceId,
    kinds,
    exceptIds: [...setup.busy, ...listed],
    minWorkerDeaths: ALONE_FROM_WORKER_DEATHS,
  });
  const whole = filterOf(open.kinds, []);
  if (!(await look(setup, run, whole))) {
    return null;
  }
  const having = await withAnother(setup, run, listingsOf(setup, open), goesOn);
  if (having === 'stopped') {
    return 'stopped';
  }
  if (having.length === 0) {
    return whole;
  }
  // Each role leaves out its own list alone: a job listed by another role is not its own to pass
  // over, and two roles that list each other's job would both be left with none.
  const theirs = new Set(having.flatMap((listing) => listing.kinds));
  const rest = open.kinds.filter((name) => !theirs.has(name));
  for (const { kinds, jobIds } of [{ kinds: rest, jobIds: [] }, ...having]) {
    // An empty list of kinds would name every kind.
    if (kinds.length === 0) {
      continue;
    }
    if (!goesOn()) {
      return 'stopped';
    }
    const filter = filterOf(kinds, jobIds);
    if (await look(setup, run, filter)) {
      return filter;
    }
  }
  return null;
}

/**
 * The first run, oldest first, for which a claim would find a job that must run alone, with the
 * filter that found it. 'none' when no run has one; 'stopped' when the pass was over before a
 * look, or a look failed, which is told and ends the looks. A run whose waiting roles cannot be
 * read is told and not looked at. A job that a role on trial lists, of a kind of that role, is left
 * out while the role has another job to claim at the look: the role's trial is that job's.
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
    let open: Awaited<ReturnType<typeof openRoles>>;
    try {
      open = await openRoles(setup, run.workspaceId, names);
    } catch (error) {
      ask.onFailed(run, 'the roles that wait could not be read', error);
      continue;
    }
    if (!ask.goesOn()) {
      return 'stopped';
    }
    // An empty list of kinds would name every kind.
    if (open.kinds.length === 0) {
      continue;
    }
    try {
      const filter = await aloneFilter(setup, run, open, ask.goesOn);
      if (filter === 'stopped') {
        return 'stopped';
      }
      if (filter !== null) {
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
 * no ordinary claim follows. Before the looks of each run it reads the roles that wait of its
 * workspace and leaves their kinds out; a run with every kind left out is not looked at. A job
 * listed by its role on trial steps aside while that role has another job to claim at the look, of
 * any count of worker deaths: it is not found, and the ordinary claims may follow. With no other job
 * it is found as any. A reading that fails is told through onFailed with its run, that run is not
 * looked at, and the looks of the others go on. A job found is claimed only when nothing is in hand,
 * for the run whose look found it, with the look's filter. It does not ask for the workspace's
 * limits: no limit is under 1, so with no place taken every registered kind has one.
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
