import type { EventBounds, ReplayStart } from '../types/events.ts';

// ASCII digits only, and few enough of them to stay an exact integer: the pattern stops after 15
// digits however long the header is.
const LAST_EVENT_ID = /^\d{1,15}$/;

export function readLastEventId(header: string | null): number | 'absent' | 'unreadable' {
  if (header === null) {
    return 'absent';
  }
  if (!LAST_EVENT_ID.test(header)) {
    return 'unreadable';
  }
  return Number(header);
}

/** Why the client's last id cannot be continued from; null when it can. */
export function staleReason(
  lastId: number,
  bounds: EventBounds | null,
): 'expired' | 'unknown' | null {
  // An id past the newest one, or any id on an empty table, was never given by this database:
  // the client read it from another one.
  if (bounds === null) {
    return lastId > 0 ? 'unknown' : null;
  }
  if (lastId > bounds.newest) {
    return 'unknown';
  }
  const isPastRemovedRows = lastId < bounds.oldest - 1;
  if (isPastRemovedRows) {
    return 'expired';
  }
  return null;
}

/**
 * True when old rows were removed while the replay read its pages and those rows began right
 * after where it started, so it may have missed some.
 */
export function lostToPrune(
  start: number,
  before: EventBounds | null,
  after: EventBounds | null,
): boolean {
  if (before === null) {
    return false;
  }
  // Pruning keeps the newest row, so only a foreign act empties the table: the table cleared by
  // hand or the database swapped. Then the rows after the start went unread.
  if (after === null) {
    return start < before.newest;
  }
  const hasOldestMoved = after.oldest > before.oldest;
  return hasOldestMoved && start < after.oldest - 1;
}

export function replayStart(header: string | null, bounds: EventBounds | null): ReplayStart {
  const newest = bounds?.newest ?? 0;
  const lastId = readLastEventId(header);
  if (lastId === 'absent') {
    return { after: newest, reset: null };
  }
  if (lastId === 'unreadable') {
    return { after: newest, reset: 'unreadable' };
  }
  const reason = staleReason(lastId, bounds);
  if (reason !== null) {
    return { after: newest, reset: reason };
  }
  return { after: lastId, reset: null };
}
