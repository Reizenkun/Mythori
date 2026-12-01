import type {
  EventType,
  FleetingEventType,
  StoredEventType,
} from '@mythori/shared/types/events.ts';
import type { EventInput, EventListener, EventStore, HubEvent, NewEvent } from '../types/events.ts';

/**
 * Sends events to the listeners of the moment. A stored event is written to the store first,
 * so a client that reconnects can be sent what it missed; a fleeting one is only sent.
 */
export class EventHub {
  readonly store: EventStore;
  readonly #listeners = new Set<EventListener>();
  // Stored publishes run one at a time. Two inserts at once may be answered in either order,
  // and a client that got id 2 before id 1 asks after a reconnect for what follows 2: event 1
  // is lost for good.
  #previousPublish: Promise<unknown> = Promise.resolve();

  constructor(store: EventStore) {
    this.store = store;
  }

  publish<T extends StoredEventType>(event: EventInput<T>): Promise<HubEvent> {
    const published = this.#previousPublish.then(() => this.#insertAndFanOut(newEvent(event)));
    // The next publish waits for this one to settle, not to succeed: a failed insert rejects
    // only its own publish.
    this.#previousPublish = published.catch(() => undefined);
    return published;
  }

  transient<T extends FleetingEventType>(event: EventInput<T>): HubEvent {
    const fleeting: HubEvent = { ...newEvent(event), id: null, createdAt: Date.now() };
    this.#fanOut(fleeting);
    return fleeting;
  }

  /** Gives the function that removes this listener. */
  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async #insertAndFanOut(event: NewEvent): Promise<HubEvent> {
    const { id, createdAt } = await this.store.insert(event);
    const stored: HubEvent = { ...event, id, createdAt };
    this.#fanOut(stored);
    return stored;
  }

  #fanOut(event: HubEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

function newEvent<T extends EventType>(event: EventInput<T>): NewEvent {
  return {
    workspaceId: event.workspaceId,
    channel: event.channel,
    type: event.type,
    payload: event.payload,
  };
}
