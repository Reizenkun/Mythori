import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { EventHub } from '../../tools/hub.ts';
import type { EventInput, HubEvent } from '../../types/events.ts';
import { MemoryEventStore } from '../memory-store.ts';

const WORKSPACE = { workspaceId: 'workspace-a', channel: WORK_CHANNEL };

const job = { id: 7, kind: 'translate', scope: 'scene' };

function jobFailed(code: string): EventInput<'job.failed'> {
  return { ...WORKSPACE, type: 'job.failed', payload: { ...job, code, final: false } };
}

function jobStarted(): EventInput<'job.started'> {
  return { ...WORKSPACE, type: 'job.started', payload: job };
}

// A macrotask runs after every promise reaction queued so far: once it has run, the hub has
// done all it can without a new answer from the store.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function heldHub(): { store: MemoryEventStore; hub: EventHub; seen: HubEvent[] } {
  const store = new MemoryEventStore();
  store.isHolding = true;
  const hub = new EventHub(store);
  const seen: HubEvent[] = [];
  hub.subscribe((event) => {
    seen.push(event);
  });
  return { store, hub, seen };
}

describe('EventHub.publish', () => {
  test('sends a stored event to listeners only after its insert resolved', async () => {
    const { store, hub, seen } = heldHub();
    const published = hub.publish(jobFailed('timeout'));
    await settle();
    expect(store.heldCount).toBe(1);
    expect(seen).toEqual([]);

    store.releaseNewest();
    const event = await published;
    expect(seen).toEqual([event]);
    expect(event).toMatchObject({ id: 1, workspaceId: 'workspace-a', type: 'job.failed' });
    expect(store.rows.map((row) => row.id)).toEqual([1]);
  });

  test('two publishes at once reach a listener as 1 then 2 though the store answers the newest insert first', async () => {
    const { store, hub, seen } = heldHub();
    const first = hub.publish(jobFailed('timeout'));
    const second = hub.publish(jobFailed('refused'));
    await settle();
    expect(store.heldCount).toBe(1);

    store.releaseNewest();
    await settle();
    expect(store.heldCount).toBe(1);
    store.releaseNewest();
    await Promise.all([first, second]);
    expect(seen.map((event) => event.id)).toEqual([1, 2]);
  });

  test('a failed insert rejects only its own publish, and the next one still arrives', async () => {
    const { store, hub, seen } = heldHub();
    const first = hub.publish(jobFailed('timeout'));
    const second = hub.publish(jobFailed('refused'));
    await settle();

    store.failNewest(new Error('the insert failed'));
    await expect(first).rejects.toThrow('the insert failed');
    await settle();
    store.releaseNewest();
    await expect(second).resolves.toMatchObject({ id: 2 });
    expect(seen.map((event) => event.id)).toEqual([2]);
  });
});

describe('EventHub.transient', () => {
  test('reaches listeners at once with no id and leaves the store empty', async () => {
    const store = new MemoryEventStore();
    const hub = new EventHub(store);
    const seen: HubEvent[] = [];
    hub.subscribe((event) => {
      seen.push(event);
    });

    const before = Date.now();
    const event = hub.transient(jobStarted());
    expect(seen).toEqual([event]);
    expect(event.id).toBeNull();
    expect(event.createdAt).toBeGreaterThanOrEqual(before);
    expect(event.createdAt).toBeLessThanOrEqual(Date.now());
    expect(store.rows).toEqual([]);
    expect(await store.bounds()).toBeNull();
  });
});

describe('EventHub.subscribe', () => {
  test('after its unsubscribe a listener gets nothing, and the others still do', async () => {
    const hub = new EventHub(new MemoryEventStore());
    const removedSeen: HubEvent[] = [];
    const keptSeen: HubEvent[] = [];
    const unsubscribe = hub.subscribe((event) => {
      removedSeen.push(event);
    });
    hub.subscribe((event) => {
      keptSeen.push(event);
    });

    unsubscribe();
    await hub.publish(jobFailed('timeout'));
    hub.transient(jobStarted());
    expect(removedSeen).toEqual([]);
    expect(keptSeen.map((event) => event.id)).toEqual([1, null]);
  });
});

describe('the path of an event', () => {
  test('the compiler refuses a stored type sent as fleeting and a fleeting one sent to be stored', () => {
    const hub = new EventHub(new MemoryEventStore());
    const runState = { runId: 1, state: 'paused' } as const;
    function sendDownTheWrongPath(): void {
      // @ts-expect-error a stored event is written before it is sent
      hub.transient({ ...WORKSPACE, type: 'run.state', payload: runState });
      // @ts-expect-error a fleeting event has no row in the store
      void hub.publish({ ...WORKSPACE, type: 'job.started', payload: job });
    }
    expectTypeOf(sendDownTheWrongPath).toBeFunction();
  });
});
