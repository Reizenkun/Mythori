import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { changeRun, endRun, liveRunOf, liveRuns, startRun } from '../store/runs.ts';
import type { Run, RunChange, RunControl, RunControlSetup, RunStore } from '../types/runs.ts';

const PAUSE = { from: ['running'], to: 'paused' } as const;
const RESUME = { from: ['paused'], to: 'running' } as const;
const STOP = { from: ['running', 'paused'], to: 'stopping' } as const;

/** The control of the workspaces' runs over the database, announcing on the hub. */
export function createRunControl(setup: RunControlSetup): RunControl {
  const store: RunStore = { db: setup.db, now: setup.now ?? Date.now };
  const { hub } = setup;

  // Published once the change is written, so an event never tells of a change that is not. A
  // publish that fails fails the call, and the change stays: the database is the truth, which the
  // loop reads on its next pass.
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

  async function changed(
    workspaceId: string,
    change: Parameters<typeof changeRun>[2],
  ): Promise<Run | null> {
    const made = await changeRun(store, workspaceId, change);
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
      await announced({ run, isChanged: true });
      await hub.publish({
        workspaceId: run.workspaceId,
        channel: WORK_CHANNEL,
        type: 'run.report',
        payload: { runId: run.id, report },
      });
      return ended;
    },
    live: () => liveRuns(store.db),
    liveOf: (workspaceId) => liveRunOf(store.db, workspaceId),
  };
}
