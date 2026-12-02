import type { EventHub } from '../tools/hub.ts';
import type { EventListener } from '../types/events.ts';

/** Wraps the hub's subscribe and gives a function that counts the listeners not yet removed. */
export function countListeners(hub: EventHub): () => number {
  const listening = new Set<EventListener>();
  const subscribe = hub.subscribe.bind(hub);
  hub.subscribe = (listener) => {
    const unsubscribe = subscribe(listener);
    listening.add(listener);
    return () => {
      listening.delete(listener);
      unsubscribe();
    };
  };
  return () => listening.size;
}
