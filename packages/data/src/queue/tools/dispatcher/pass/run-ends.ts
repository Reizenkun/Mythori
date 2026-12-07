import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';

/**
 * Whether the run has nothing more to do: it was asked to stop, or it runs and no job of a
 * registered kind waits or runs in its workspace.
 */
async function isOver(setup: PassSetup, run: Run): Promise<boolean> {
  if (run.state === 'stopping') {
    return true;
  }
  if (run.state !== 'running') {
    return false;
  }
  // An empty list of kinds would name every job: with no kind registered, nothing is left to do.
  const kinds = setup.registry.names();
  if (kinds.length === 0) {
    return true;
  }
  return !(await setup.queue.anyActive({ workspaceId: run.workspaceId, kinds }));
}

/**
 * Ends the run when no job of it is in hand and it has nothing more to do. A run the control does
 * not end, as one paused since the pass read it, stays as it is.
 */
export async function endIfOver(
  setup: PassSetup,
  term: Term,
  run: Run,
  goesOn: () => boolean,
): Promise<void> {
  if (term.slots.countOf(run.id) > 0 || !(await isOver(setup, run)) || !goesOn()) {
    return;
  }
  const ended = await setup.control.end(run.id);
  if (ended !== null) {
    term.runAborts.delete(run.id);
  }
}
