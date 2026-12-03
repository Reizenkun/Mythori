import type { EventPayload, EventsResetReason, EventType } from '@mythori/shared/types/events.ts';
import type { ShellFailure } from './shell.ts';

/** An event of the stream, its payload read by its type's schema: `id` is null for a fleeting one. */
export type ServerEvent = {
  [T in EventType]: {
    id: number | null;
    channel: string;
    type: T;
    payload: EventPayload<T>;
    createdAt: number;
  };
}[EventType];

/** One frame of the stream as the page reads it; an unknown type keeps only its id. */
export type StreamFrame =
  | { kind: 'ping' }
  | { kind: 'reset'; reason: EventsResetReason }
  | { kind: 'event'; event: ServerEvent }
  | { kind: 'unknown'; id: number | null }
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
  /** Takes each frame that could be read; a break it returns ends the connection with it. */
  onFrame: (frame: Exclude<StreamFrame, { kind: 'unreadable' }>) => StreamBreak | null;
}

/** Why the page should read its snapshot again: a new connection, or the reason of a reset. */
export type ResyncReason = 'connected' | EventsResetReason;

/**
 * The stream as the page shows it: `attempt` counts the breaks since a connection last stayed live
 * for the follower's STEADY_MS.
 */
export type StreamState =
  | { status: 'connecting' }
  | { status: 'live' }
  | { status: 'waiting'; reason: StreamBreak; attempt: number }
  | { status: 'stopped' };

/** What the page does with the stream: its events, its resyncs and its state. */
export interface EventsHandlers {
  onEvent: (event: ServerEvent) => void;
  onResync: (reason: ResyncReason) => void;
  onState: (state: StreamState) => void;
}

/** A stream being followed. */
export interface EventsFollower {
  stop: () => void;
  /** The last event id of the snapshot the page read: the position, while none is known. */
  snapshotAt: (lastEventId: number) => void;
}
