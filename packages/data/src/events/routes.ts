import { eventsQuery } from '@mythori/shared/schemas/events.ts';
import { Elysia, sse } from 'elysia';
import { channelsOf } from './tools/channels.ts';
import { streamEvents } from './tools/stream.ts';
import type { EventsAccess, StreamFrame } from './types/events.ts';

function toSse(frame: StreamFrame) {
  if (frame.kind === 'ping') {
    return sse({ event: 'ping', data: frame.at });
  }
  if (frame.kind === 'reset') {
    return sse({ event: 'events.reset', data: { reason: frame.reason } });
  }
  const { event } = frame;
  // The workspace is the reader's own, so it stays off the wire.
  const data = {
    id: event.id,
    channel: event.channel,
    type: event.type,
    payload: event.payload,
    createdAt: event.createdAt,
  };
  return sse({ id: event.id, event: event.type, data });
}

export function eventsRoutes(access: (request: Request) => EventsAccess) {
  // Without the query schema a generator handler gets no query at all.
  return new Elysia().get(
    '/api/events',
    async function* ({ request, query }) {
      const { hub, workspaceId } = access(request);
      // The stream ends on the request's own abort: a cancelled body alone would leave the
      // listener in the hub until its next event or ping.
      const frames = streamEvents(hub, {
        scope: { workspaceId, channels: channelsOf(query.channels) },
        lastEventId: request.headers.get('last-event-id'),
        signal: request.signal,
      });
      for await (const frame of frames) {
        yield toSse(frame);
      }
    },
    { query: eventsQuery },
  );
}
