import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { changeRun, endRun, liveRunOf, liveRuns, startRun } from '../store/runs.ts';
import type {
  Run,
  RunChange,
  RunControl,
  RunControlSetup,
  RunMove,
  RunStore,
} from '../types/runs.ts';
import { EndNotAnnouncedError } from './end-not-announced.ts';

const PAUSE: RunMove = { from: ['running'], to: 'paused' };
const RESUME: RunMove = { from: ['paused'], to: 'running' };
const STOP: RunMove = { from: ['running', 'paused'], to: 'stopping' };

/** The control of the workspaces' runs over the database, announcing on the hub. */
export function createRunControl(setup: RunControlSetup): RunControl {
  const store: RunStore = { db: setup.db, now: setup.now ?? Date.now };
  const { hub } = setup;

  // Published once the change is written, so an event never tells of a change that is not. A
  // publish that fails fails the call, and the change stays: the database is the truth. The loop
  // reads a start, pause, resume or stop on its next pass. An end it does not read again, since the
  // live runs leave ended ones out: end throws EndNotAnnouncedError, and nothing announces that
  // end again.
  async function announced(change: RunChange): Promise<Run> {
    const { run } = change;
    if (change.isChanged) {
      await hub.publish({
        workspaceId: run.workspaceId,
        channel: WORK_CHANNEL,
        type: 'run.state',
        payload: { runId: run.id, state: run.state },
      });
    }
    return run;
  }

  async function changed(workspaceId: string, move: RunMove): Promise<Run | null> {
    const made = await changeRun(store, workspaceId, move);
    return made === null ? null : await announced(made);
  }

  return {
    start: async (run) => await announced(await startRun(store, run)),
    pause: (workspaceId) => changed(workspaceId, PAUSE),
    resume: (workspaceId) => changed(workspaceId, RESUME),
    stop: (workspaceId) => changed(workspaceId, STOP),
    end: async (runId) => {
      const ended = await endRun(store, runId);
      if (ended === null) {
        return null;
      }
      const { run, report } = ended;
      // The end is written: a publish that fails is thrown as an end not announced, so that the
      // caller does not take the run for one still going.
      try {
        await announced({ run, isChanged: true });
      } catch (error) {
        throw new EndNotAnnouncedError(ended, 'state', error);
      }
      try {
        await hub.publish({
          workspaceId: run.workspaceId,
          channel: WORK_CHANNEL,
          type: 'run.report',
          payload: { runId: run.id, report },
        });
      } catch (error) {
        throw new EndNotAnnouncedError(ended, 'report', error);
      }
      return ended;
    },
    live: () => liveRuns(store.db),
    liveOf: (workspaceId) => liveRunOf(store.db, workspaceId),
  };
}
