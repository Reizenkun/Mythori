import { eventKinds, eventsReset, streamEvent } from '@mythori/shared/schemas/events.ts';
import type { EventType } from '@mythori/shared/types/events.ts';
import type { EventSourceMessage } from 'eventsource-parser';
import type { z } from 'zod';
import type { ServerEvent, StreamFrame } from '../../types/events.ts';

const PING_EVENT = 'ping';
const RESET_EVENT = 'events.reset';

/**
 * Reads one frame of the event stream. A ping is not read further; a reset and an event are read
 * by the shared schemas, an event's payload by its type's own. An envelope that reads, with a type
 * the page does not know or a payload its type's schema refuses, is unread with its id, so a
 * stored one still moves the position. Anything else that fails to read is unreadable: it gives no
 * id to trust.
 */
export function toFrame(message: EventSourceMessage): StreamFrame {
  if (message.event === PING_EVENT) {
    return { kind: 'ping' };
  }
  const data = jsonOf(message.data);
  if (data === null) {
    return { kind: 'unreadable' };
  }
  if (message.event === RESET_EVENT) {
    const reset = eventsReset.safeParse(data.value);
    return reset.success ? { kind: 'reset', reason: reset.data.reason } : { kind: 'unreadable' };
  }
  return eventFrame(data.value);
}

function eventFrame(value: unknown): StreamFrame {
  const envelope = streamEvent.safeParse(value);
  if (!envelope.success) {
    return { kind: 'unreadable' };
  }
  const { type, id } = envelope.data;
  if (!isEventType(type)) {
    return { kind: 'unread', id };
  }
  const schema: z.ZodType = eventKinds[type].payload;
  const payload = schema.safeParse(envelope.data.payload);
  if (!payload.success) {
    return { kind: 'unread', id };
  }
  // The payload was read by the schema of this very type, which TypeScript cannot follow.
  const event = { ...envelope.data, type, payload: payload.data } as ServerEvent;
  return { kind: 'event', event };
}

// An own key only: a type such as constructor is no event the page knows.
function isEventType(type: string): type is EventType {
  return Object.hasOwn(eventKinds, type);
}

function jsonOf(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}
