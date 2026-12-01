import type { EventPayload, EventsResetReason, EventType } from '@mythori/shared/types/events.ts';
import type { EventHub } from '../tools/hub.ts';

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
  /**
   * The lowest and highest id kept in the whole table, every workspace's rows counted, because a
   * client's position is an id of that one sequence. Null when the table is empty, which pruning
   * never makes it.
   */
  bounds(): Promise<EventBounds | null>;
  /**
   * Removes the rows below the first one younger than `keepDays` days; when every row is older,
   * all but the newest. So it removes a run of the lowest ids and never empties the table. Gives
   * how many rows it removed.
   */
  prune(keepDays: number): Promise<number>;
}

/** Where a stream starts: the stored events after `after` are replayed. */
export interface ReplayStart {
  after: number;
  /** Why the client's own position was not kept; null when it was, or when it named none. */
  reset: EventsResetReason | null;
}

export type StreamFrame =
  | { kind: 'ping'; at: number }
  | { kind: 'reset'; reason: EventsResetReason }
  | { kind: 'event'; event: HubEvent };

export interface StreamRequest {
  scope: EventScope;
  /** The request's `Last-Event-ID` header as it came; null when it had none. */
  lastEventId: string | null;
  signal: AbortSignal;
}

/** What the events route serves a request from: the hub, and the workspace whose events it reads. */
export interface EventsAccess {
  hub: EventHub;
  workspaceId: string;
}
