import type {
  EventType,
  FleetingEventType,
  StoredEventType,
} from '@mythori/shared/types/events.ts';
import { reasonOf } from '../../errors/index.ts';
import type { EventInput, EventListener, EventStore, HubEvent, NewEvent } from '../types/events.ts';
import { EventOutcomeUnknownError } from './outcome-unknown.ts';

/**
 * Sends events to the listeners of the moment. A stored event is written to the store first,
 * so a client that reconnects can be sent what it missed; a fleeting one is only sent.
 */
export class EventHub {
  readonly store: EventStore;
  readonly #listeners = new Set<EventListener>();
  // Stored publishes run one at a time. Two inserts at once may be answered in either order,
  // and a client that got id 2 before id 1 asks after a reconnect for what follows 2: event 1
  // is lost for good. An insert whose outcome is unknown can still commit after a later event's:
  // a client that reconnects may be sent it twice or never, or, while it is still being replayed,
  // after a newer event.
  #previousPublish: Promise<unknown> = Promise.resolve();

  constructor(store: EventStore) {
    this.store = store;
  }

  // Async for the copy's sake: a payload that cannot be copied is a rejection, not a throw.
  async publish<T extends StoredEventType>(event: EventInput<T>): Promise<HubEvent> {
    const copy = copyOf(event, 'the event was not stored');
    const published = this.#previousPublish.then(() => this.#insertAndFanOut(copy));
    // The next publish waits for this one to settle, not to succeed: a failed insert rejects
    // only its own publish.
    this.#previousPublish = published.catch(() => undefined);
    return published;
  }

  transient<T extends FleetingEventType>(event: EventInput<T>): HubEvent {
    const copy = copyOf(event, 'the event was not sent');
    const fleeting: HubEvent = { ...copy, id: null, createdAt: Date.now() };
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
    const { id, createdAt } = await this.#insert(event);
    const stored: HubEvent = { ...event, id, createdAt };
    this.#fanOut(stored);
    return stored;
  }

  /**
   * An event that may be stored is sent at once and without an id: a listener that heard nothing
   * would not know of a change that may have been kept, and there is no id to go on from.
   */
  async #insert(event: NewEvent): Promise<{ id: number; createdAt: number }> {
    try {
      return await this.store.insert(event);
    } catch (error) {
      if (error instanceof EventOutcomeUnknownError) {
        this.#fanOut({ ...event, id: null, createdAt: Date.now() });
      }
      throw error;
    }
  }

  #fanOut(event: HubEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

/**
 * The hub's own copy of the event, taken at the call: a publish waits for its turn and for the
 * store, and the caller may change its event meanwhile. Throws, with the failure's words first,
 * when the payload has no JSON form.
 */
function copyOf<T extends EventType>(event: EventInput<T>, failure: string): NewEvent {
  const { workspaceId, channel, type } = event;
  try {
    return { workspaceId, channel, type, payload: jsonCopy(event.payload) };
  } catch (error) {
    const reason = reasonOf(error);
    throw new Error(`${failure}: its payload cannot be written as JSON: ${reason}`, {
      cause: error,
    });
  }
}

function jsonCopy(value: unknown): unknown {
  const text: string | undefined = JSON.stringify(value);
  if (text === undefined) {
    throw new Error('JSON gives no text for it');
  }
  return JSON.parse(text);
}
