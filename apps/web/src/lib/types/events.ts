import type { EventPayload, EventsResetReason, EventType } from '@mythori/shared/types/events.ts';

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
