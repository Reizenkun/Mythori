import type {
  EventBounds,
  EventScope,
  EventStore,
  HubEvent,
  StreamFrame,
  StreamRequest,
} from '../types/events.ts';
import type { EventHub } from './hub.ts';
import { lostToPrune, replayStart } from './replay-start.ts';

export const PING_MS = 15_000;
export const PAGE_SIZE = 500;
// A client that stops reading has this many events kept for it. At one more, nothing more is
// kept for it and its stream ends at its next read; on reconnecting it is replayed the stored
// events it missed.
export const MAX_PENDING = 10_000;

type Wake = 'event' | 'idle' | 'aborted';

export function isInScope(event: HubEvent, scope: EventScope): boolean {
  if (event.workspaceId !== scope.workspaceId) {
    return false;
  }
  return scope.channels === null || scope.channels.includes(event.channel);
}

/** The events of one stream's scope that arrived while the stream was busy or waiting. */
class Inbox {
  readonly #scope: EventScope;
  readonly #pending: HubEvent[] = [];
  readonly #unsubscribe: () => void;
  #isFull = false;
  #wake: (() => void) | null = null;

  constructor(hub: EventHub, scope: EventScope) {
    this.#scope = scope;
    this.#unsubscribe = hub.subscribe((event) => {
      this.#receive(event);
    });
  }

  get isFull(): boolean {
    return this.#isFull;
  }

  get isEmpty(): boolean {
    return this.#pending.length === 0;
  }

  /** Gives the pending events oldest first, including those that arrive while it gives them. */
  *drain(): Generator<HubEvent> {
    let event = this.#pending.shift();
    while (event !== undefined) {
      yield event;
      event = this.#pending.shift();
    }
  }

  /** Waits for the first of: an event, PING_MS of quiet, the abort. */
  async wait(signal: AbortSignal): Promise<Wake> {
    const { promise, resolve } = Promise.withResolvers<Wake>();
    const onAbort = (): void => {
      resolve('aborted');
    };
    const timer = setTimeout(() => {
      resolve('idle');
    }, PING_MS);
    this.#wake = () => {
      resolve('event');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      this.#wake = null;
      signal.removeEventListener('abort', onAbort);
    }
  }

  close(): void {
    this.#unsubscribe();
  }

  // The hub does not guard its listeners: a throw here would fail the publish that called it,
  // and the listeners after this one would miss the event.
  #receive(event: HubEvent): void {
    if (this.#isFull || !isInScope(event, this.#scope)) {
      return;
    }
    if (this.#pending.length >= MAX_PENDING) {
      this.#overflow();
    } else {
      this.#pending.push(event);
    }
    this.#wake?.();
  }

  // An inbox that took an event again once a read made room would send a newer stored id than
  // the one it dropped, and a reconnect from that id would lose the dropped one for good. So it
  // takes nothing more, and keeps nothing: stored events come back by replay after the
  // reconnect, fleeting ones are lost in any reconnect gap anyway, and a client that never reads
  // again costs no memory and no listener.
  #overflow(): void {
    this.#isFull = true;
    this.#pending.length = 0;
    this.#unsubscribe();
  }
}

function pingFrame(): StreamFrame {
  return { kind: 'ping', at: Date.now() };
}

// Where a replay starts, and the bounds read at connect that later reads are compared with.
interface ReplayFrom {
  after: number;
  before: EventBounds | null;
}

/**
 * Sends the stored events after `from.after` page by page; gives the id the live events continue
 * after. When rows it had not reached were removed, it sends an expired reset instead of the
 * page and stops.
 */
async function* replay(
  inbox: Inbox,
  store: EventStore,
  request: StreamRequest,
  from: ReplayFrom,
): AsyncGenerator<StreamFrame, number> {
  let sent = from.after;
  // A stream whose inbox overflowed ends at its next read, so no page is read for it. A page
  // already read still goes out: a connection that got a page always moves the client forward.
  while (!request.signal.aborted && !inbox.isFull) {
    const page = await store.page(request.scope, sent, PAGE_SIZE);
    if (request.signal.aborted) {
      return sent;
    }
    // Pruning removes a run of the lowest ids, so a gap can lie only between the last id sent
    // and the page's first row: bounds read after the page show whether one opened.
    const now = await store.bounds();
    if (request.signal.aborted) {
      return sent;
    }
    if (lostToPrune(sent, from.before, now)) {
      yield { kind: 'reset', reason: 'expired' };
      return now?.newest ?? 0;
    }
    for (const event of page) {
      if (request.signal.aborted) {
        return sent;
      }
      // A row of the store always has its id.
      sent = event.id as number;
      yield { kind: 'event', event };
    }
    if (page.length < PAGE_SIZE) {
      return sent;
    }
  }
  return sent;
}

async function* live(
  inbox: Inbox,
  signal: AbortSignal,
  replayedId: number,
): AsyncGenerator<StreamFrame> {
  let sent = replayedId;
  while (!signal.aborted) {
    for (const event of inbox.drain()) {
      // A stored event that came in during the replay may have been sent by it already. One
      // without an id, fleeting or one that may be stored, has nothing to compare: it always
      // goes out.
      const { id } = event;
      if (id !== null && id <= sent) {
        continue;
      }
      if (id !== null) {
        sent = id;
      }
      yield { kind: 'event', event };
      if (signal.aborted) {
        return;
      }
    }
    if (inbox.isFull) {
      return;
    }
    const wake = await inbox.wait(signal);
    if (signal.aborted) {
      return;
    }
    if (wake === 'idle' && inbox.isEmpty) {
      yield pingFrame();
    }
  }
}

/**
 * The frames of one client's stream: a ping, the stored events it missed, then the events as
 * they are published. It listens before it reads the store, so no event falls between the two.
 */
export async function* streamEvents(
  hub: EventHub,
  request: StreamRequest,
): AsyncGenerator<StreamFrame> {
  const { signal } = request;
  if (signal.aborted) {
    return;
  }
  const inbox = new Inbox(hub, request.scope);
  // At the abort itself: a read of the store can take seconds, and the stream sees the abort only
  // after it.
  const leave = (): void => {
    inbox.close();
  };
  signal.addEventListener('abort', leave, { once: true });
  try {
    // Elysia builds the response only at the first frame, so a store that cannot be read here
    // becomes an error answer instead of an event stream that closes at once.
    const before = await hub.store.bounds();
    if (signal.aborted) {
      return;
    }
    // Elysia sends the response's headers with the first frame: without one at once, a client
    // waits up to PING_MS for them.
    yield pingFrame();
    if (signal.aborted) {
      return;
    }
    const start = replayStart(request.lastEventId, before);
    if (start.reset !== null) {
      yield { kind: 'reset', reason: start.reset };
      if (signal.aborted) {
        return;
      }
    }
    const replayedId = yield* replay(inbox, hub.store, request, { after: start.after, before });
    if (signal.aborted) {
      return;
    }
    yield* live(inbox, signal, replayedId);
  } finally {
    signal.removeEventListener('abort', leave);
    inbox.close();
  }
}
