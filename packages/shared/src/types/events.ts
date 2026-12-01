import type { z } from 'zod';
import type { eventKinds, eventsResetReason, streamEvent } from '../schemas/events.ts';
import type { modelField } from '../schemas/model-choices.ts';
import type { runState } from '../schemas/runs.ts';

export type EventType = keyof typeof eventKinds;

export type StoredEventType = {
  [T in EventType]: (typeof eventKinds)[T]['stored'] extends true ? T : never;
}[EventType];

export type FleetingEventType = Exclude<EventType, StoredEventType>;

export type EventPayload<T extends EventType> = z.infer<(typeof eventKinds)[T]['payload']>;

export type StreamEvent = z.infer<typeof streamEvent>;

export type EventsResetReason = z.infer<typeof eventsResetReason>;

export type ModelField = z.infer<typeof modelField>;

export type RunState = z.infer<typeof runState>;
