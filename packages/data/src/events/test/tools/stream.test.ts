import { getEventListeners } from 'node:events';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { settle } from '../../../test-stream/index.ts';
import { EventHub } from '../../tools/hub.ts';
import { MAX_PENDING, PAGE_SIZE, PING_MS, streamEvents } from '../../tools/stream.ts';
import type { EventBounds, EventInput, EventScope, StreamFrame } from '../../types/events.ts';
import { countListeners } from '../listener-count.ts';
import { DAY_MS, MemoryEventStore } from '../memory-store.ts';

const WORKSPACE_ID = 'workspace-a';
const SCOPE: EventScope = { workspaceId: WORKSPACE_ID, channels: [WORK_CHANNEL] };
const job = { id: 7, kind: 'translate', scope: 'scene' };

// The age in days past which the memory store's removal takes a row. The program itself removes no
// old events yet.
const KEEP_DAYS = 7;

function stored(
  workspaceId = WORKSPACE_ID,
  channel: string = WORK_CHANNEL,
): EventInput<'job.failed'> {
  return {
    workspaceId,
    channel,
    type: 'job.failed',
    payload: { ...job, code: 'timeout', isFinal: false },
  };
}

function fleeting(
  workspaceId = WORKSPACE_ID,
  channel: string = WORK_CHANNEL,
): EventInput<'job.progress'> {
  return { workspaceId, channel, type: 'job.progress', payload: job };
}

async function publishMany(hub: EventHub, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await hub.publish(stored());
  }
}

function connect(hub: EventHub, lastEventId: string | null) {
  const controller = new AbortController();
  const frames: StreamFrame[] = [];
  const request = { scope: SCOPE, lastEventId, signal: controller.signal };
  const done = (async () => {
    for await (const frame of streamEvents(hub, request)) {
      frames.push(frame);
    }
  })();
  const close = async (): Promise<void> => {
    controller.abort();
    await done;
  };
  return { frames, close };
}

// A stored event shows as its id; a ping, a reset and a fleeting event by name.
function kinds(frames: readonly StreamFrame[]): (number | string)[] {
  return frames.map((frame) => {
    if (frame.kind === 'ping') {
      return 'ping';
    }
    if (frame.kind === 'reset') {
      return `reset:${frame.reason}`;
    }
    return frame.event.id ?? 'fleeting';
  });
}

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

async function releasePages(store: MemoryEventStore): Promise<void> {
  while (store.heldPageCount > 0) {
    store.releasePage();
    await settle();
  }
}

// A stream read frame by frame, as a client that may stop reading reads it.
function openFrames(hub: EventHub, lastEventId: string | null): AsyncGenerator<StreamFrame> {
  return streamEvents(hub, { scope: SCOPE, lastEventId, signal: new AbortController().signal });
}

// Fills the inbox of a stream that is not reading up to the last place it keeps.
function fillInbox(hub: EventHub): void {
  for (let i = 0; i < MAX_PENDING; i++) {
    hub.transient(fleeting());
  }
}

// The id of a stored event's frame; none for any other frame or for the end of the stream.
function storedIdsOf(result: IteratorResult<StreamFrame>): number[] {
  if (result.done === true) {
    return [];
  }
  const frame = result.value;
  if (frame.kind !== 'event' || frame.event.id === null) {
    return [];
  }
  return [frame.event.id];
}

async function storedIdsToEnd(
  frames: AsyncGenerator<StreamFrame>,
  read: Promise<IteratorResult<StreamFrame>>,
): Promise<number[]> {
  const ids: number[] = [];
  let result = await read;
  while (result.done !== true) {
    ids.push(...storedIdsOf(result));
    result = await frames.next();
  }
  return ids;
}

// The stored ids a client gets when it reconnects with the last id it received.
async function storedIdsAfter(hub: EventHub, lastId: number | undefined): Promise<number[]> {
  const client = connect(hub, String(lastId ?? 0));
  await settle();
  await client.close();
  return kinds(client.frames).filter((kind): kind is number => typeof kind === 'number');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('streamEvents: the start', () => {
  test('the first frame is a ping, sent once the store has been read', async () => {
    const store = new MemoryEventStore();
    const bounds = vi.spyOn(store, 'bounds');
    const frames = openFrames(new EventHub(store), null);
    const first = await frames.next();
    expect(first.value).toMatchObject({ kind: 'ping' });
    expect(bounds).toHaveBeenCalledTimes(1);
    await frames.return(undefined);
  });

  test('a store that cannot be read at connect fails the first read and leaves no listener', async () => {
    const store = new MemoryEventStore();
    const failure = new Error('the database is down');
    vi.spyOn(store, 'bounds').mockRejectedValue(failure);
    const hub = new EventHub(store);
    const listenerCount = countListeners(hub);
    await expect(openFrames(hub, null).next()).rejects.toBe(failure);
    expect(listenerCount()).toBe(0);
  });

  test('a connection without the header gets no event stored before it, and one published after', async () => {
    const hub = new EventHub(new MemoryEventStore());
    await publishMany(hub, 3);
    const client = connect(hub, null);
    await settle();
    await hub.publish(stored());
    await settle();
    expect(kinds(client.frames)).toEqual(['ping', 4]);
    await client.close();
  });

  test('a client that connects with the newest id it read earlier gets exactly what came since', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 3);
    const newest = (await store.bounds())?.newest;
    await publishMany(hub, 2);
    const client = connect(hub, String(newest));
    await settle();
    await hub.publish(stored());
    await settle();
    expect(kinds(client.frames)).toEqual(['ping', 4, 5, 6]);
    await client.close();
  });

  test.each([
    { header: '2', reason: 'expired' },
    { header: '99', reason: 'unknown' },
    { header: 'abc', reason: 'unreadable' },
  ])(
    'the header $header gets a reset for $reason, then only what is published after',
    async ({ header, reason }) => {
      const store = new MemoryEventStore();
      const hub = new EventHub(store);
      await publishMany(hub, 6);
      store.removeUpTo(4);
      const client = connect(hub, header);
      await settle();
      await hub.publish(stored());
      await settle();
      expect(kinds(client.frames)).toEqual(['ping', `reset:${reason}`, 7]);
      await client.close();
    },
  );

  // Pruning a table whose rows are all old keeps the newest, so a client's id is still read
  // against this database's own ids.
  test.each([
    { header: '3', expected: ['ping', 'reset:expired'] },
    { header: '4', expected: ['ping', 5] },
  ])(
    'after every row grew old and was pruned, the header $header gets $expected',
    async ({ header, expected }) => {
      const store = new MemoryEventStore();
      const hub = new EventHub(store);
      await publishMany(hub, 5);
      for (const row of store.rows) {
        row.createdAt -= (KEEP_DAYS + 1) * DAY_MS;
      }
      await store.prune(KEEP_DAYS);
      const client = connect(hub, header);
      await settle();
      expect(kinds(client.frames)).toEqual(expected);
      await client.close();
    },
  );
});

describe('streamEvents: the replay', () => {
  test('a reconnect with an id gets the rest across three pages, in order, once', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 2 * PAGE_SIZE + 100);
    const page = vi.spyOn(store, 'page');
    const client = connect(hub, '10');
    await settle();
    expect(kinds(client.frames)).toEqual(['ping', ...range(11, 2 * PAGE_SIZE + 100)]);
    expect(page).toHaveBeenCalledTimes(3);
    await client.close();
  });

  test('an event published while a page is on its way arrives once, after the replay', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, PAGE_SIZE + 100);
    store.isHoldingPages = true;
    const client = connect(hub, '0');
    await settle();
    expect(store.heldPageCount).toBe(1);
    // Published while the first page is on its way: the second page holds it as well.
    await hub.publish(stored());
    store.releasePage();
    await settle();
    expect(store.heldPageCount).toBe(1);
    // Published while the last page is on its way: no page holds it, only the live events.
    await hub.publish(stored());
    await releasePages(store);
    expect(kinds(client.frames)).toEqual(['ping', ...range(1, PAGE_SIZE + 102)]);
    await client.close();
  });

  test('a fleeting event sent during the replay arrives after it and is in no later replay', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 3);
    store.isHoldingPages = true;
    const first = connect(hub, '0');
    await settle();
    hub.transient(fleeting());
    await releasePages(store);
    expect(kinds(first.frames)).toEqual(['ping', 1, 2, 3, 'fleeting']);
    await first.close();

    store.isHoldingPages = false;
    const second = connect(hub, '3');
    await settle();
    expect(kinds(second.frames)).toEqual(['ping']);
    await second.close();
  });

  test('rows removed while the first page is on its way give an expired reset before any event past them', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, PAGE_SIZE + 100);
    store.isHoldingPages = true;
    const client = connect(hub, '1');
    await settle();
    store.removeUpTo(PAGE_SIZE + 50);
    await releasePages(store);
    expect(kinds(client.frames)).toEqual(['ping', 'reset:expired']);
    await client.close();
  });

  test('rows removed between two page reads give an expired reset before any event past them', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, PAGE_SIZE + 5);
    const frames = openFrames(hub, '0');
    const firstFrames: StreamFrame[] = [];
    for (let i = 0; i < PAGE_SIZE + 1; i++) {
      const result = await frames.next();
      if (result.done !== true) {
        firstFrames.push(result.value);
      }
    }
    expect(kinds(firstFrames)).toEqual(['ping', ...range(1, PAGE_SIZE)]);

    store.removeUpTo(PAGE_SIZE + 4);
    const afterRemoval = await frames.next();
    expect(afterRemoval.value).toEqual({ kind: 'reset', reason: 'expired' });
    const waiting = frames.next();
    await hub.publish(stored());
    expect(storedIdsOf(await waiting)).toEqual([PAGE_SIZE + 6]);
    await frames.return(undefined);
  });
});

describe('streamEvents: a client that leaves', () => {
  test('an abort while the bounds are read takes the listener away before the read ends', async () => {
    const store = new MemoryEventStore();
    const held = Promise.withResolvers<EventBounds | null>();
    const bounds = vi.spyOn(store, 'bounds').mockReturnValue(held.promise);
    const hub = new EventHub(store);
    const listenerCount = countListeners(hub);
    const client = connect(hub, null);
    await settle();
    expect(bounds).toHaveBeenCalledTimes(1);
    expect(listenerCount()).toBe(1);

    const closed = client.close();
    expect(listenerCount()).toBe(0);
    held.resolve(null);
    await closed;
    expect(client.frames).toEqual([]);
  });

  test('an abort while a page of the replay is read takes the listener away before the read ends', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 3);
    store.isHoldingPages = true;
    const listenerCount = countListeners(hub);
    const client = connect(hub, '0');
    await settle();
    expect(store.heldPageCount).toBe(1);
    expect(listenerCount()).toBe(1);

    const closed = client.close();
    expect(listenerCount()).toBe(0);
    store.releasePage();
    await closed;
    expect(kinds(client.frames)).toEqual(['ping']);
  });

  test('an abort while the client does not read takes the listener away without another read', async () => {
    const hub = new EventHub(new MemoryEventStore());
    const listenerCount = countListeners(hub);
    const controller = new AbortController();
    const request = { scope: SCOPE, lastEventId: null, signal: controller.signal };
    const frames = streamEvents(hub, request);
    await frames.next();
    expect(listenerCount()).toBe(1);

    controller.abort();
    expect(listenerCount()).toBe(0);
    expect((await frames.next()).done).toBe(true);
  });

  test('a stream whose client left before it began takes no listener and gives no frame', async () => {
    const store = new MemoryEventStore();
    const held = Promise.withResolvers<EventBounds | null>();
    vi.spyOn(store, 'bounds').mockReturnValue(held.promise);
    const hub = new EventHub(store);
    const listenerCount = countListeners(hub);
    const request = { scope: SCOPE, lastEventId: null, signal: AbortSignal.abort() };
    const first = streamEvents(hub, request).next();
    await settle();
    expect(listenerCount()).toBe(0);
    held.resolve(null);
    expect((await first).done).toBe(true);
  });

  test('a stream that ends without an abort leaves nothing on its signal', async () => {
    const { signal } = new AbortController();
    const request = { scope: SCOPE, lastEventId: null, signal };
    const frames = streamEvents(new EventHub(new MemoryEventStore()), request);
    await frames.next();
    await frames.return(undefined);
    expect(getEventListeners(signal, 'abort')).toEqual([]);
  });
});

describe('streamEvents: the live events', () => {
  test("another workspace's and another channel's events do not arrive", async () => {
    const hub = new EventHub(new MemoryEventStore());
    const otherWorkspace = 'workspace-b';
    const otherChannel = 'project-1';
    await hub.publish(stored(otherWorkspace));
    await hub.publish(stored(WORKSPACE_ID, otherChannel));
    await hub.publish(stored());
    const client = connect(hub, '0');
    await settle();
    hub.transient(fleeting(otherWorkspace));
    hub.transient(fleeting(WORKSPACE_ID, otherChannel));
    await hub.publish(stored(otherWorkspace));
    await hub.publish(stored(WORKSPACE_ID, otherChannel));
    await hub.publish(stored());
    hub.transient(fleeting());
    await settle();
    expect(kinds(client.frames)).toEqual(['ping', 3, 6, 'fleeting']);
    await client.close();
  });

  test('an idle stream pings after 15 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const client = connect(new EventHub(new MemoryEventStore()), null);
    await settle();
    await vi.advanceTimersByTimeAsync(PING_MS - 1);
    expect(kinds(client.frames)).toEqual(['ping']);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(kinds(client.frames)).toEqual(['ping', 'ping']);
    await client.close();
  });

  test('an abort while idle ends the stream and leaves no listener and no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hub = new EventHub(new MemoryEventStore());
    const listenerCount = countListeners(hub);
    const client = connect(hub, null);
    await settle();
    expect(listenerCount()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    await client.close();
    expect(listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a reader that does not read keeps no listener once its inbox overflows, and its stream ends at the next read', async () => {
    const hub = new EventHub(new MemoryEventStore());
    const listenerCount = countListeners(hub);
    const frames = openFrames(hub, null);
    await frames.next();
    const waiting = frames.next();
    await settle();
    fillInbox(hub);
    hub.transient(fleeting());
    expect(listenerCount()).toBe(0);

    const result = await waiting;
    expect(result.done).toBe(true);
  });
});

describe('streamEvents: an inbox that overflowed', () => {
  test('an inbox that overflows before the replay starts ends the stream at the next read, with no page read', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 3);
    const page = vi.spyOn(store, 'page');
    const frames = openFrames(hub, '0');
    await frames.next();
    fillInbox(hub);
    hub.transient(fleeting());

    const result = await frames.next();
    expect(result.done).toBe(true);
    expect(page).not.toHaveBeenCalled();
  });

  test('an event published between the reads of a full inbox is not lost', async () => {
    const hub = new EventHub(new MemoryEventStore());
    const frames = openFrames(hub, null);
    await frames.next();
    const waiting = frames.next();
    await settle();
    await hub.publish(stored());
    const firstIds = storedIdsOf(await waiting);
    fillInbox(hub);
    await hub.publish(stored());

    const nextRead = frames.next();
    await settle();
    await hub.publish(stored());
    firstIds.push(...(await storedIdsToEnd(frames, nextRead)));
    const reconnected = await storedIdsAfter(hub, firstIds.at(-1));
    expect(firstIds).toEqual([1]);
    expect(reconnected).toEqual([2, 3]);
  });

  test('an event published between reads after the inbox filled during the replay is not lost', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, 3);
    store.isHoldingPages = true;
    const frames = openFrames(hub, '0');
    await frames.next();
    const waiting = frames.next();
    await settle();
    fillInbox(hub);
    await hub.publish(stored());
    store.isHoldingPages = false;
    store.releasePage();

    // The replay's three events, then one read more: it makes room in an inbox that kept its events.
    const firstIds: number[] = [];
    let result = await waiting;
    while (result.done !== true && firstIds.length < 3) {
      firstIds.push(...storedIdsOf(result));
      result = await frames.next();
    }
    await hub.publish(stored());
    firstIds.push(...storedIdsOf(result), ...(await storedIdsToEnd(frames, frames.next())));
    const reconnected = await storedIdsAfter(hub, firstIds.at(-1));
    expect(firstIds).toEqual([1, 2, 3]);
    expect(reconnected).toEqual([4, 5]);
  });
});
