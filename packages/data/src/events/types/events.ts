import type { EventPayload, EventType } from '@mythori/shared/types/events.ts';

/** An event as the code that publishes it writes it: the payload is the one of its type. */
export interface EventInput<T extends EventType> {
  workspaceId: string;
  channel: string;
  type: T;
  payload: EventPayload<T>;
}

/** An event as the store receives it. */
export interface NewEvent {
  workspaceId: string;
  channel: string;
  type: string;
  payload: unknown;
}

export interface HubEvent extends NewEvent {
  /** null for a fleeting event, which is never stored. */
  id: number | null;
  /** Milliseconds since the epoch. */
  createdAt: number;
}

export type EventListener = (event: HubEvent) => void;

export interface EventScope {
  workspaceId: string;
  /** null: every channel. */
  channels: readonly string[] | null;
}

export interface EventBounds {
  oldest: number;
  newest: number;
}

export interface EventStore {
  insert(event: NewEvent): Promise<{ id: number; createdAt: number }>;
  /** The events of the scope after `afterId`, id ascending, at most `limit` of them. */
  page(scope: EventScope, afterId: number, limit: number): Promise<HubEvent[]>;
  /** The lowest and highest id kept; null when the table is empty. */
  bounds(): Promise<EventBounds | null>;
  /** Removes the events older than `keepDays` days and gives how many rows it removed. */
  prune(keepDays: number): Promise<number>;
}
