import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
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

/** All the logic of the work reaches outside itself: the backend. None rejects. */
export interface WorkDoors {
  snapshot(signal: AbortSignal): Promise<ApiAnswer<RunSnapshot>>;
  follow(handlers: EventsHandlers): EventsFollower;
}

export interface Work {
  readonly snapshot: SnapshotState;
  readonly stream: StreamState;
  /** A reading of the snapshot is out. */
  readonly isReading: boolean;
  /** Follows the stream and reads the snapshot. Only the first call does. */
  start(): void;
  /**
   * Reads the snapshot again. Resolves when a reading sent after the call has ended; at once before
   * start(), and at stop() or after it, when no reading is awaited.
   */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
