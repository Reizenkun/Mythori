import type { RunReport, RunState } from '@mythori/shared/types/runs.ts';
import type { Database, runs } from '../../database/index.ts';
import type { EventHub } from '../../events/index.ts';
import type { Clock } from '../../queue/index.ts';

/** A run's row as the part reads it. */
export type Run = typeof runs.$inferSelect;

/** A run to start: the workspace it works in, and the user who starts it. */
export interface NewRun {
  workspaceId: string;
  startedBy: string;
}

/** A move of a workspace's live run: to `to`, when it stands at one of `from`. */
export interface RunMove {
  from: readonly RunState[];
  to: RunState;
}

/** The workspace's live run after a call, and whether the call changed it. */
export interface RunChange {
  run: Run;
  isChanged: boolean;
}

/** A run as its end wrote it, with the report written with it. */
export interface EndedRun {
  run: Run;
  report: RunReport;
}

/** What every store function of the runs works with. */
export interface RunStore {
  db: Database;
  now: Clock;
}

/** What the runs' control works with: the database, the hub it announces on, and its clock. */
export interface RunControlSetup {
  db: Database;
  hub: EventHub;
  /** Date.now when left out. */
  now?: Clock;
}

/**
 * Starts, pauses, resumes and stops the one live run of a workspace. A call that changes a run's
 * state announces it with a `run.state` event once the change is written.
 */
export interface RunControl {
  /** The workspace's live run: a new running one, or the one already there, unchanged. */
  start(run: NewRun): Promise<Run>;
  /**
   * Pauses a running run. Like resume and stop, returns the live run as it stands after, or null
   * when the workspace has none.
   */
  pause(workspaceId: string): Promise<Run | null>;
  /** Lets a paused run go on. */
  resume(workspaceId: string): Promise<Run | null>;
  /** Asks a running or paused run to stop. */
  stop(workspaceId: string): Promise<Run | null>;
  /**
   * Ends a running or stopping run with its report, and announces the end, then the report. Null
   * when the run is paused, ended or gone.
   */
  end(runId: number): Promise<EndedRun | null>;
  /** Every run not ended, the oldest first. */
  live(): Promise<Run[]>;
  /** The workspace's run that has not ended; null when it has none. */
  liveOf(workspaceId: string): Promise<Run | null>;
}

/**
 * What the runs' routes serve a request from: the workspace whose run it is about, the user who
 * asks, and the hub the control announces on.
 */
export interface RunsAccess {
  db: Database;
  control: RunControl;
  hub: EventHub;
  workspaceId: string;
  userId: string;
}
