import type { RunAction, RunSnapshot, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { EventsFollower, EventsHandlers, StreamState } from '../../../lib/types/events.ts';
import type { Trouble } from '../../../lib/types/trouble.ts';

/**
 * What the page knows of the run. Failed: nothing was ever read. Shown: the last good reading, and
 * in `stale` the newest reading's trouble, null while the newest one is good.
 */
export type SnapshotState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; snapshot: RunSnapshot; stale: Trouble | null };

/**
 * What the page says of the last command when it did not do what it asked. No run: there was no live
 * one left to pause, resume or stop.
 */
export type ControlNote = { kind: 'trouble'; trouble: Trouble } | { kind: 'no_run' };

/** All the logic of the work reaches outside itself: the backend. None rejects. */
export interface WorkDoors {
  snapshot(signal: AbortSignal): Promise<ApiAnswer<RunSnapshot>>;
  act(action: RunAction): Promise<ApiAnswer<RunStateAnswer>>;
  follow(handlers: EventsHandlers): EventsFollower;
}

export interface Work {
  readonly snapshot: SnapshotState;
  readonly stream: StreamState;
  /** A reading of the snapshot is out. */
  readonly isReading: boolean;
  /** The command that is out, until the reading after it has ended. */
  readonly sending: RunAction | null;
  /** What the last command left to say; the next one drops it. */
  readonly note: ControlNote | null;
  /** Follows the stream and reads the snapshot. Only the first call does. */
  start(): void;
  /**
   * Sends a command, one at a time, and reads the snapshot after it whatever its answer: a change
   * of the run whose event could not be stored sends none.
   */
  act(action: RunAction): Promise<void>;
  /**
   * Reads the snapshot again. Resolves when a reading sent after the call has ended; at once before
   * start(), and at stop() or after it, when no reading is awaited.
   */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
