import type { z } from 'zod';
import type { eventKinds, eventsResetReason, streamEvent } from '../schemas/events.ts';

export type EventType = keyof typeof eventKinds;

export type StoredEventType = {
  [T in EventType]: (typeof eventKinds)[T]['isStored'] extends true ? T : never;
}[EventType];

export type FleetingEventType = Exclude<EventType, StoredEventType>;

export type EventPayload<T extends EventType> = z.infer<(typeof eventKinds)[T]['payload']>;

export type StreamEvent = z.infer<typeof streamEvent>;

export type EventsResetReason = z.infer<typeof eventsResetReason>;
