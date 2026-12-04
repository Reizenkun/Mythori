import type {
  EventsFollower,
  EventsHandlers,
  StreamBreak,
  StreamFrame,
  StreamState,
} from '../../types/events.ts';
import { readStream } from './read-stream.ts';

/** The wait after the first break; each later break doubles it. */
export const FIRST_RETRY_MS = 500;
/** The longest wait before a retry. */
export const LONGEST_RETRY_MS = 10_000;
/** How long a connection stays live before the retries start over. */
export const STEADY_MS = 10_000;

type ReadFrame = Exclude<StreamFrame, { kind: 'unreadable' }>;

// What the follower keeps across its connections.
interface Following {
  handlers: EventsHandlers;
  signal: AbortSignal;
  position: number | null;
}

/**
 * Follows the backend's events across reconnections until stop(). A connection starts at the last
 * stored id read; its first frame makes the stream live and asks the page to read its snapshot
 * again, and a reset drops the position and asks the same with its reason. Every break is retried
 * after a wait that doubles up to the longest, and starts over once a connection has stayed live
 * for STEADY_MS: a connection that breaks right after its first frame does not. A throw of onEvent
 * or onResync ends the connection as a handler break; a throw of onState is written to the console
 * and the stream goes on. No handler is called after stop().
 */
export function followEvents(handlers: EventsHandlers): EventsFollower {
  const controller = new AbortController();
  const following: Following = {
    handlers: untilStopped(handlers, controller.signal),
    signal: controller.signal,
    position: null,
  };
  tellState(following.handlers, { status: 'connecting' });
  // Never rejects: readStream never throws, and the handlers' throws are caught.
  follow(following);
  return {
    stop: () => {
      if (controller.signal.aborted) {
        return;
      }
      controller.abort();
      tellState(handlers, { status: 'stopped' });
    },
    snapshotAt: (lastEventId) => {
      if (following.position === null) {
        following.position = lastEventId;
      }
    },
  };
}

async function follow(following: Following): Promise<void> {
  let attempt = 0;
  while (!following.signal.aborted) {
    let steady: ReturnType<typeof setTimeout> | undefined;
    const end = await readStream({
      position: following.position,
      signal: following.signal,
      onFrame: frameTaker(following, () => {
        steady = setTimeout(() => {
          attempt = 0;
        }, STEADY_MS);
      }),
    });
    // The connection has ended, by a break or by the stop.
    clearTimeout(steady);
    if (end === null || following.signal.aborted) {
      return;
    }
    attempt += 1;
    tellState(following.handlers, { status: 'waiting', reason: end, attempt });
    await pause(retryDelay(attempt), following.signal);
  }
}

// Takes the frames of one connection: the first makes the stream live and asks for a resync.
function frameTaker(following: Following, onLive: () => void) {
  let isLive = false;
  return (frame: ReadFrame): StreamBreak | null => {
    if (!isLive) {
      isLive = true;
      onLive();
      tellState(following.handlers, { status: 'live' });
      const end = handled(() => {
        following.handlers.onResync('connected');
      });
      if (end !== null) {
        return end;
      }
    }
    return handled(() => {
      take(following, frame);
    });
  };
}

// A stored event moves the position before the page sees it. An event the page cannot read moves
// it too, so the stream goes on past it, and is not delivered: the page reads its snapshot again.
function take(following: Following, frame: ReadFrame): void {
  if (frame.kind === 'reset') {
    following.position = null;
    following.handlers.onResync(frame.reason);
    return;
  }
  if (frame.kind === 'unread') {
    moveTo(following, frame.id);
    following.handlers.onResync('event_unread');
  }
  if (frame.kind === 'event') {
    moveTo(following, frame.event.id);
    following.handlers.onEvent(frame.event);
  }
}

function moveTo(following: Following, id: number | null): void {
  if (id !== null) {
    following.position = id;
  }
}

// A throw of the page's handler ends the connection; the position has already moved past it.
function handled(deliver: () => void): StreamBreak | null {
  try {
    deliver();
    return null;
  } catch (error) {
    return { kind: 'handler', detail: detailOf(error) };
  }
}

// What the page's throw says, read without ever throwing: the follower must outlive a thrown value
// that cannot be read, such as a revoked proxy or an object with no prototype.
function detailOf(error: unknown): string {
  try {
    if (error instanceof Error) {
      const { message } = error;
      if (typeof message === 'string') {
        return message;
      }
    }
    return typeof error === 'string' ? error : String(error);
  } catch {
    return '';
  }
}

// The state is only the page's view of the stream: the stream goes on without it, and the throw is
// written where a developer sees it.
function tellState(handlers: EventsHandlers, state: StreamState): void {
  try {
    handlers.onState(state);
  } catch (error) {
    console.error('The page could not take the state of the event stream:', error);
  }
}

// The page's handlers, silent once the follower is stopped: a frame already read is not delivered.
function untilStopped(handlers: EventsHandlers, signal: AbortSignal): EventsHandlers {
  return {
    onEvent: (event) => {
      if (!signal.aborted) {
        handlers.onEvent(event);
      }
    },
    onResync: (reason) => {
      if (!signal.aborted) {
        handlers.onResync(reason);
      }
    },
    onState: (state) => {
      if (!signal.aborted) {
        handlers.onState(state);
      }
    },
  };
}

// The first wait after a steady connection, doubled at each break after it, up to the longest.
function retryDelay(attempt: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** (attempt - 1), LONGEST_RETRY_MS);
}

// Waits the delay, or until the stop, which clears the timer.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onStop = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onStop);
      resolve();
    }, ms);
    signal.addEventListener('abort', onStop, { once: true });
  });
}
