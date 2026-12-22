import type { Run } from '../../../../runs/index.ts';
import { EndNotAnnouncedError } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';
import { toldOf } from './call-limit.ts';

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
  const isAnyLeft = await toldOf(setup, {
    what: `the look for jobs left of run ${run.id} of workspace ${run.workspaceId}`,
    ask: () => setup.queue.anyActive({ workspaceId: run.workspaceId, kinds }),
  });
  return !isAnyLeft;
}

/**
 * Ends the run when no job of it is in hand and it has nothing more to do. A run the control does
 * not end, as one paused since the pass read it, stays as it is. An end that is written and not
 * announced is a fault of the events, and the run is over all the same.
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
  try {
    const ended = await toldOf(setup, {
      what: `the end of run ${run.id} of workspace ${run.workspaceId}`,
      ask: () => setup.control.end(run.id),
    });
    if (ended !== null) {
      term.runAborts.delete(run.id);
    }
  } catch (error) {
    if (!(error instanceof EndNotAnnouncedError)) {
      throw error;
    }
    // The run as its end was written, read after the wait, not the run given before it.
    const { id, workspaceId } = error.ended.run;
    term.runAborts.delete(id);
    setup.runner.onFault({
      where: 'event',
      message: `workspace ${workspaceId}: ${error.message}`,
      cause: error.cause,
    });
  }
}
