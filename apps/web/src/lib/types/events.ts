import type { EventPayload, EventsResetReason, EventType } from '@mythori/shared/types/events.ts';
import type { ShellFailure } from './shell.ts';

/**
 * An event of the stream, its payload read by its type's schema: `id` is null for a fleeting one
 * and for one that may be stored or not.
 */
export type ServerEvent = {
  [T in EventType]: {
    id: number | null;
    channel: string;
    type: T;
    payload: EventPayload<T>;
    createdAt: number;
  };
}[EventType];

/**
 * One frame of the stream as the page reads it. Unread: the envelope reads, but its type is not
 * known here or its type's schema refuses the payload; it keeps only its id. Unreadable: nothing
 * in it can be trusted, not even an id.
 */
export type StreamFrame =
  | { kind: 'ping' }
  | { kind: 'reset'; reason: EventsResetReason }
  | { kind: 'event'; event: ServerEvent }
  | { kind: 'unread'; id: number | null }
  | { kind: 'unreadable' };

/** Why one connection of the stream ended. */
export type StreamBreak =
  | { kind: 'no_backend'; failure: ShellFailure }
  | { kind: 'unreachable' }
  | { kind: 'connect_timeout' }
  | { kind: 'refused'; httpStatus: number; code: string | null }
  | { kind: 'not_a_stream' }
  | { kind: 'ended' }
  | { kind: 'silent' }
  | { kind: 'broken' }
  | { kind: 'unreadable' }
  | { kind: 'handler'; detail: string };

/** One connection of the stream: where it starts, the caller's stop, and what takes its frames. */
export interface StreamRequest {
  /** The id of the last stored event read, sent as Last-Event-ID; null sends none. */
  position: number | null;
  signal: AbortSignal;
  /**
   * Takes each frame that could be read; a break it returns ends the connection with it. It must
   * not throw: readStream never throws only while it does not. The follower's does not.
   */
  onFrame: (frame: Exclude<StreamFrame, { kind: 'unreadable' }>) => StreamBreak | null;
}

/**
 * Why the page should read its snapshot again: a new connection, the reason of a reset, or an
 * event it could not read.
 */
export type ResyncReason = 'connected' | 'event_unread' | EventsResetReason;

/**
 * The stream as the page shows it. `connecting` is only the time before the first attempt's
 * outcome. `waiting` holds from a break until the first frame of a later connection, through the
 * wait and the attempt after it; its `attempt` counts the breaks since a connection last stayed
 * live for the follower's STEADY_MS.
 */
export type StreamState =
  | { status: 'connecting' }
  | { status: 'live' }
  | { status: 'waiting'; reason: StreamBreak; attempt: number }
  | { status: 'stopped' };

/** What the page does with the stream: its events, its resyncs and its state. */
export interface EventsHandlers {
  onEvent: (event: ServerEvent) => void;
  /**
   * Called for every reason, and may be called again while the page's earlier read is still on
   * its way: a connection followed by a reset, or a run of unread events. The page keeps only the
   * answer of its newest read.
   */
  onResync: (reason: ResyncReason) => void;
  onState: (state: StreamState) => void;
}

/** A stream being followed. */
export interface EventsFollower {
  stop: () => void;
  /** The last event id of the snapshot the page read: the position, while none is known. */
  snapshotAt: (lastEventId: number) => void;
}

/**
 * Reads a page's snapshot again whenever it is asked to: one reading at a time, each starting at
 * least REREAD_GAP_MS after the start of the one before it.
 */
export interface Rereader {
  /**
   * Asks for a reading that starts after this call; the promise resolves when it has ended. Asks
   * that wait together share one reading.
   */
  ask(): Promise<void>;
  /**
   * Starts nothing more. Every ask resolves, also one whose reading is still out, and so does each
   * later one. The reading that is out is its owner's to end.
   */
  stop(): void;
}
