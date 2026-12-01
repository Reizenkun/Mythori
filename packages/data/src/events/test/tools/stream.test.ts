import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EventHub } from '../../tools/hub.ts';
import { MAX_PENDING, PAGE_SIZE, PING_MS, streamEvents } from '../../tools/stream.ts';
import type { EventInput, EventScope, StreamFrame } from '../../types/events.ts';
import { countListeners } from '../listener-count.ts';
import { MemoryEventStore } from '../memory-store.ts';

const WORKSPACE_ID = 'workspace-a';
const SCOPE: EventScope = { workspaceId: WORKSPACE_ID, channels: [WORK_CHANNEL] };
const job = { id: 7, kind: 'translate', scope: 'scene' };

function stored(
  workspaceId = WORKSPACE_ID,
  channel: string = WORK_CHANNEL,
): EventInput<'job.failed'> {
  return {
    workspaceId,
    channel,
    type: 'job.failed',
    payload: { ...job, code: 'timeout', final: false },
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

// A macrotask runs after every promise reaction queued so far: once it has run, the stream has
// done all it can without a new answer from the store or a new event.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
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

afterEach(() => {
  vi.useRealTimers();
});

describe('streamEvents: the start', () => {
  test('the first frame is a ping, sent before the store is read', async () => {
    const store = new MemoryEventStore();
    const bounds = vi.spyOn(store, 'bounds');
    const frames = streamEvents(new EventHub(store), {
      scope: SCOPE,
      lastEventId: null,
      signal: new AbortController().signal,
    });
    const first = await frames.next();
    expect(first.value).toMatchObject({ kind: 'ping' });
    expect(bounds).not.toHaveBeenCalled();
    await frames.return(undefined);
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

  test('rows removed while the replay reads its pages give an expired reset after it', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    await publishMany(hub, PAGE_SIZE + 100);
    store.isHoldingPages = true;
    const client = connect(hub, '1');
    await settle();
    store.removeUpTo(PAGE_SIZE + 50);
    await releasePages(store);
    expect(kinds(client.frames)).toEqual([
      'ping',
      ...range(2, PAGE_SIZE + 1),
      ...range(PAGE_SIZE + 51, PAGE_SIZE + 100),
      'reset:expired',
    ]);
    await client.close();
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

  test('a reader that does not read gets the events kept for it, then the end, and no listener stays', async () => {
    const hub = new EventHub(new MemoryEventStore());
    const listenerCount = countListeners(hub);
    const frames = streamEvents(hub, {
      scope: SCOPE,
      lastEventId: null,
      signal: new AbortController().signal,
    });
    await frames.next();
    const waiting = frames.next();
    await settle();
    for (let i = 0; i <= MAX_PENDING; i++) {
      hub.transient(fleeting());
    }

    let eventCount = 0;
    let result = await waiting;
    while (result.done !== true) {
      expect(result.value.kind).toBe('event');
      eventCount += 1;
      result = await frames.next();
    }
    expect(eventCount).toBe(MAX_PENDING);
    expect(listenerCount()).toBe(0);
  });
});
