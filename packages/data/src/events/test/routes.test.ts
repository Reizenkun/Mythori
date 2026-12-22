import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { Elysia } from 'elysia';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import { readFrames, settle } from '../../test-stream/index.ts';
import { eventsRoutes } from '../routes.ts';
import { EventHub } from '../tools/hub.ts';
import type { EventInput } from '../types/events.ts';
import { countListeners } from './listener-count.ts';
import { MemoryEventStore } from './memory-store.ts';

const WORKSPACE_ID = 'workspace-a';
const job = { id: 7, kind: 'translate', scope: 'scene' };

// An idle stream must still answer at once: its first frame carries the headers.
const RESPONSE_LIMIT_MS = 1000;

const ID_LINE = 'id: ';

function jobFailed(channel: string = WORK_CHANNEL): EventInput<'job.failed'> {
  return {
    workspaceId: WORKSPACE_ID,
    channel,
    type: 'job.failed',
    payload: { ...job, code: 'timeout', isFinal: false },
  };
}

function jobStarted(): EventInput<'job.started'> {
  return { workspaceId: WORKSPACE_ID, channel: WORK_CHANNEL, type: 'job.started', payload: job };
}

function served() {
  const store = new MemoryEventStore();
  const hub = new EventHub(store);
  const listenerCount = countListeners(hub);
  const app = eventsRoutes(() => ({ hub, workspaceId: WORKSPACE_ID }));
  return { store, hub, app, listenerCount };
}

async function open(
  app: ReturnType<typeof eventsRoutes>,
  { lastEventId, query = '' }: { lastEventId?: string; query?: string } = {},
) {
  const controller = new AbortController();
  const headers = new Headers();
  if (lastEventId !== undefined) {
    headers.set('last-event-id', lastEventId);
  }
  const request = new Request(`http://localhost/api/events${query}`, {
    headers,
    signal: controller.signal,
  });
  const response = await app.handle(request);
  return { response, frames: readFrames(response), close: () => controller.abort() };
}

async function publishMany(hub: EventHub, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await hub.publish(jobFailed());
  }
}

function idsOf(frames: readonly string[]): number[] {
  const ids: number[] = [];
  for (const frame of frames) {
    const idLine = frame.split('\n').find((line) => line.startsWith(ID_LINE));
    if (idLine !== undefined) {
      ids.push(Number(idLine.slice(ID_LINE.length)));
    }
  }
  return ids;
}

function hasId(id: number): (frames: readonly string[]) => boolean {
  return (frames) => idsOf(frames).includes(id);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/events', () => {
  test('answers an idle stream at once, as an event stream', async () => {
    const { app } = served();
    const startedAt = performance.now();
    const client = await open(app);
    const elapsedMs = performance.now() - startedAt;
    expect(client.response.headers.get('content-type')).toBe('text/event-stream');
    expect(elapsedMs).toBeLessThan(RESPONSE_LIMIT_MS);
    client.close();
  });

  test('answers a store that cannot be read at connect with an error, not an event stream', async () => {
    const { app, store, listenerCount } = served();
    vi.spyOn(store, 'bounds').mockRejectedValue(new Error('the database is down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = await open(app);
    await client.frames.until(() => false);
    expect(client.response.status).toBe(500);
    expect(client.response.headers.get('content-type')).not.toBe('text/event-stream');
    expect(warn).not.toHaveBeenCalled();
    expect(listenerCount()).toBe(0);
  });

  test('sends a ping, a reset, a stored and a fleeting event in their wire shape', async () => {
    const { app, hub } = served();
    const openedAt = Date.now();
    const client = await open(app, { lastEventId: 'abc' });
    await client.frames.until((frames) => frames.length >= 2);
    const stored = await hub.publish(jobFailed());
    const fleeting = hub.transient(jobStarted());
    const frames = await client.frames.until((read) => read.length >= 4);

    expect(frames[0]).toMatch(/^event: ping\ndata: \d+$/);
    const pingAt = Number(frames[0]?.slice('event: ping\ndata: '.length));
    expect(pingAt).toBeGreaterThanOrEqual(openedAt);
    expect(pingAt).toBeLessThanOrEqual(Date.now());
    expect(frames[1]).toBe('event: events.reset\ndata: {"reason":"unreadable"}');
    expect(frames[2]).toBe(
      `id: 1\nevent: job.failed\ndata: {"id":1,"channel":"work","type":"job.failed","payload":{"id":7,"kind":"translate","scope":"scene","code":"timeout","isFinal":false},"createdAt":${stored.createdAt}}`,
    );
    expect(frames[3]).toBe(
      `event: job.started\ndata: {"id":null,"channel":"work","type":"job.started","payload":{"id":7,"kind":"translate","scope":"scene"},"createdAt":${fleeting.createdAt}}`,
    );
    expect(frames).toHaveLength(4);
    client.close();
  });

  // Events 1 and 4 are on work, 2 on project-1, 3 on project-2: event 4 closes the read, so a
  // channel let through by mistake shows before it.
  test.each([
    { name: 'no channels', query: '', ids: [1, 2, 3, 4] },
    { name: 'an empty list', query: '?channels=', ids: [1, 2, 3, 4] },
    { name: 'one channel', query: '?channels=work', ids: [1, 4] },
    { name: 'a comma list', query: '?channels=work,project-1', ids: [1, 2, 4] },
    { name: 'a comma list with empty items', query: '?channels=work,,project-1,', ids: [1, 2, 4] },
    { name: 'a repeated key', query: '?channels=work&channels=project-1', ids: [1, 2, 4] },
    { name: 'an encoded comma', query: '?channels=work%2Cproject-1', ids: [1, 2, 4] },
  ])('with $name sends the events of those channels', async ({ query, ids }) => {
    const { app, hub } = served();
    const client = await open(app, { lastEventId: '0', query });
    expect(client.response.status).toBe(200);
    await hub.publish(jobFailed(WORK_CHANNEL));
    await hub.publish(jobFailed('project-1'));
    await hub.publish(jobFailed('project-2'));
    await hub.publish(jobFailed(WORK_CHANNEL));
    const frames = await client.frames.until(hasId(4));
    expect(idsOf(frames)).toEqual(ids);
    client.close();
  });

  // The database refuses a text that holds a null character: without the schema's own refusal
  // the stream would open and break at its first page.
  test.each([
    { name: 'one channel', query: '?channels=a%00' },
    { name: 'one of a repeated key', query: '?channels=a&channels=b%00' },
  ])('refuses a null character in $name before a stream opens', async ({ query }) => {
    const { app, listenerCount } = served();
    const refusing = new Elysia().use(invalidRequestAnswer()).use(app);
    const response = await refusing.handle(new Request(`http://localhost/api/events${query}`));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: 'request.invalid' } });
    expect(listenerCount()).toBe(0);
  });

  test('a reconnect with the last id gets the stored events it missed, in order, once, and not the fleeting one', async () => {
    const { app, hub } = served();
    const first = await open(app, { lastEventId: '0' });
    await hub.publish(jobFailed());
    await first.frames.until(hasId(1));
    first.close();
    await settle();

    await publishMany(hub, 3);
    hub.transient(jobStarted());
    const second = await open(app, { lastEventId: '1' });
    const frames = await second.frames.until(hasId(4));
    expect(idsOf(frames)).toEqual([2, 3, 4]);
    expect(frames.some((frame) => frame.includes('event: job.started'))).toBe(false);
    second.close();
  });

  test('a connection without the header gets nothing stored before it', async () => {
    const { app, hub } = served();
    await publishMany(hub, 3);
    const client = await open(app);
    await client.frames.until((frames) => frames.length >= 1);
    await settle();
    await hub.publish(jobFailed());
    const frames = await client.frames.until(hasId(4));
    expect(frames).toHaveLength(2);
    expect(idsOf(frames)).toEqual([4]);
    client.close();
  });

  test('a stale id gets a reset, and no event from before follows it', async () => {
    const { app, hub, store } = served();
    await publishMany(hub, 6);
    store.removeUpTo(4);
    const client = await open(app, { lastEventId: '2' });
    await client.frames.until((frames) => frames.length >= 2);
    await settle();
    await hub.publish(jobFailed());
    const frames = await client.frames.until(hasId(7));
    expect(frames[1]).toBe('event: events.reset\ndata: {"reason":"expired"}');
    expect(idsOf(frames)).toEqual([7]);
    client.close();
  });

  test('leaves no listener in the hub once the request is aborted', async () => {
    const { app, listenerCount } = served();
    const client = await open(app);
    await client.frames.until((frames) => frames.length >= 1);
    await settle();
    expect(listenerCount()).toBe(1);
    client.close();
    await settle();
    expect(listenerCount()).toBe(0);
  });
});
