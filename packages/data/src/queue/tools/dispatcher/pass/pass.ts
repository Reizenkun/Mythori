import { reasonOf } from '../../../../errors/index.ts';
import type { Run } from '../../../../runs/index.ts';
import type { PassSetup, Term } from '../../../types/dispatcher.ts';
import type { KindRegistry } from '../../../types/kinds.ts';
import { createSlots } from '../slots.ts';
import { aloneTurn } from './alone-turn.ts';
import { toldOf } from './call-limit.ts';
import { claimTurn } from './claim-turn.ts';
import { endIfOver } from './run-ends.ts';

/** A new term of leading: no place taken, no run read, no job in hand. */
export function newTerm(registry: KindRegistry): Term {
  return {
    slots: createSlots(registry),
    abort: new AbortController(),
    runStates: new Map(),
    runAborts: new Map(),
    inHand: new Map(),
  };
}

/**
 * Whether the pass goes on: the term is not aborted and this program still leads the queue. A
 * lead found gone aborts the term, so that its jobs hand themselves back.
 */
function goesOn(setup: PassSetup, term: Term): boolean {
  if (!term.abort.signal.aborted && !setup.isLeading()) {
    term.abort.abort(new Error('this program no longer leads the queue'));
  }
  return !term.abort.signal.aborted;
}

function runFault(setup: PassSetup, run: Run, what: string, error: unknown): void {
  setup.runner.onFault({
    where: 'pass',
    message: `run ${run.id} of workspace ${run.workspaceId}: ${what}: ${reasonOf(error)}`,
    cause: error,
  });
}

/** The live runs, copied as they were read, or null after the fault when they could not be read. */
async function liveRuns(setup: PassSetup): Promise<Run[] | null> {
  try {
    const live = await toldOf(setup, {
      what: 'the read of the live runs',
      ask: () => setup.control.live(),
    });
    // Copied: a control that changes the rows it gave does not change what this pass works on.
    return live.map((run) => ({ ...run }));
  } catch (error) {
    const message = `the live runs could not be read: ${reasonOf(error)}`;
    setup.runner.onFault({ where: 'pass', message, cause: error });
    return null;
  }
}

/**
 * One pass of the loop: aborts the jobs of the runs asked to stop, claims for each running run, the
 * oldest first, as the places of its workspace allow, and ends the runs that have nothing more to
 * do. A run's turn to claim ends once a job of the term has ended since the turn began: a place
 * freed during the turn is filled by the next pass, which that end asks for. A job that must run
 * alone comes first: while one is in hand, or one can be claimed that does not step aside for
 * another job of its role on trial, no other job is claimed, and it is claimed once nothing is in
 * hand. After every wait it reads whether the term is aborted and whether this program still leads:
 * once either says no, it claims nothing more, ends no run and returns. A failure in one run's part
 * is a fault, that run is not ended in this pass, and the pass goes on with the next run; a failed
 * look for a job that must run alone claims nothing more in the pass. A run whose waiting roles
 * could not be read is not served and not ended in that pass. Never rejects. Passes of one term must
 * not overlap: the caller awaits one before it starts the next, because a place is read before the
 * claim that takes it.
 */
export async function pass(setup: PassSetup, term: Term): Promise<void> {
  const isOn = (): boolean => goesOn(setup, term);
  const live = await liveRuns(setup);
  if (live === null || !isOn()) {
    return;
  }
  term.runStates.clear();
  for (const run of live) {
    term.runStates.set(run.id, run.state);
    if (run.state === 'stopping') {
      term.runAborts.get(run.id)?.abort(new Error(`run ${run.id} was asked to stop`));
    }
  }
  const failed = new Set<number>();
  const onFailed = (run: Run, what: string, error: unknown): void => {
    runFault(setup, run, what, error);
    failed.add(run.id);
  };
  const running = live.filter((each) => each.state === 'running');
  const mayClaim = await aloneTurn(setup, term, running, { goesOn: isOn, onFailed });
  if (!isOn()) {
    return;
  }
  for (const run of mayClaim ? running.filter((each) => !failed.has(each.id)) : []) {
    try {
      await claimTurn(setup, term, run, isOn);
    } catch (error) {
      onFailed(run, 'its turn to claim failed', error);
    }
    if (!isOn()) {
      return;
    }
  }
  for (const run of live.filter((each) => !failed.has(each.id))) {
    try {
      await endIfOver(setup, term, run, isOn);
    } catch (error) {
      runFault(setup, run, 'it could not be ended', error);
    }
    if (!isOn()) {
      return;
    }
  }
}
