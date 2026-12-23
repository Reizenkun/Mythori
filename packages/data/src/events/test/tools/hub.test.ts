import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';
import { settle } from '../../../test-stream/index.ts';
import { EventHub } from '../../tools/hub.ts';
import { EventOutcomeUnknownError } from '../../tools/outcome-unknown.ts';
import type { EventInput, HubEvent } from '../../types/events.ts';
import { MemoryEventStore } from '../memory-store.ts';

const WORKSPACE = { workspaceId: 'workspace-a', channel: WORK_CHANNEL };

const job = { id: 7, kind: 'translate', scope: 'scene' };

function jobFailed(code: string): EventInput<'job.failed'> {
  return { ...WORKSPACE, type: 'job.failed', payload: { ...job, code, isFinal: false } };
}

function jobStarted(): EventInput<'job.started'> {
  return { ...WORKSPACE, type: 'job.started', payload: job };
}

/** Payloads JSON has no form for, though the types let none of them by. */
const UNWRITABLE = [
  { name: 'a bigint', payload: { ...job, code: 1n, isFinal: false }, reason: /BigInt/ },
  { name: 'no payload', payload: undefined, reason: /JSON gives no text for it$/ },
];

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

  test('stores an event as it was at the call, though its caller changes it while an earlier one is written', async () => {
    const { store, hub, seen } = heldHub();
    const first = hub.publish(jobFailed('timeout'));
    const event = jobFailed('refused');
    const second = hub.publish(event);
    event.workspaceId = 'workspace-b';
    event.channel = 'project-1';
    event.payload.code = 'changed';
    await settle();
    store.releaseNewest();
    await first;
    await settle();
    store.releaseNewest();
    await second;
    expect(store.rows[1]).toMatchObject(jobFailed('refused'));
    expect(seen[1]).toMatchObject(jobFailed('refused'));
  });

  test('a listener hears the payload as it was at the call, though its caller changes it while its insert is out', async () => {
    const { store, hub, seen } = heldHub();
    const event = jobFailed('timeout');
    const published = hub.publish(event);
    await settle();
    expect(store.heldCount).toBe(1);
    event.payload.code = 'changed';
    store.releaseNewest();
    await published;
    expect(seen.map((heard) => heard.payload)).toEqual([jobFailed('timeout').payload]);
  });

  test('an event that may be stored is heard once without an id, its publish rejects, and the next one is stored', async () => {
    const { store, hub, seen } = heldHub();
    const unknown = hub.publish(jobFailed('timeout'));
    const next = hub.publish(jobFailed('refused'));
    await settle();
    const error = new EventOutcomeUnknownError('its commit did not answer');
    const before = Date.now();
    store.failNewest(error);
    await expect(unknown).rejects.toBe(error);
    expect(seen).toEqual([{ ...jobFailed('timeout'), id: null, createdAt: expect.any(Number) }]);
    expect(seen[0]?.createdAt).toBeGreaterThanOrEqual(before);
    expect(seen[0]?.createdAt).toBeLessThanOrEqual(Date.now());

    await settle();
    store.releaseNewest();
    await expect(next).resolves.toMatchObject({ id: 2 });
    expect(seen.map((event) => event.id)).toEqual([null, 2]);
  });

  test.each([
    { name: 'null', thrown: null },
    { name: 'a string', thrown: 'the insert failed' },
    {
      name: 'a plain object',
      thrown: { message: 'the event may be stored or not: it is not said' },
    },
  ])(
    'an insert that rejects with $name rejects its publish with it, and no listener hears the event',
    async ({ thrown }) => {
      const { store, hub, seen } = heldHub();
      const published = hub.publish(jobFailed('timeout'));
      await settle();
      store.failNewest(thrown as unknown as Error);
      await expect(published).rejects.toBe(thrown);
      expect(seen).toEqual([]);
    },
  );

  test.each(UNWRITABLE)(
    'with $name rejects at once, never reaches the store and holds no other publish',
    async ({ payload, reason }) => {
      const { store, hub, seen } = heldHub();
      const insert = vi.spyOn(store, 'insert');
      const first = hub.publish(jobFailed('timeout'));
      const refusals: Error[] = [];
      const unwritable = { ...WORKSPACE, type: 'job.failed', payload } as never;
      hub.publish(unwritable).catch((error: Error) => refusals.push(error));
      const next = hub.publish(jobFailed('refused'));
      await settle();
      const message = 'the event was not stored: its payload cannot be written as JSON: ';
      expect(refusals).toHaveLength(1);
      expect(refusals[0]?.message.startsWith(message)).toBe(true);
      expect(refusals[0]?.message).toMatch(reason);
      expect(store.heldCount).toBe(1);

      store.releaseNewest();
      await first;
      await settle();
      store.releaseNewest();
      await next;
      expect(insert).toHaveBeenCalledTimes(2);
      expect(seen.map((event) => event.id)).toEqual([1, 2]);
    },
  );
});

describe('EventHub.transient', () => {
  test('a listener keeps the event as it was at the call, though its caller changes it after', () => {
    const hub = new EventHub(new MemoryEventStore());
    const seen: HubEvent[] = [];
    hub.subscribe((event) => {
      seen.push(event);
    });
    const event = { ...jobStarted(), payload: { ...job } };
    hub.transient(event);
    event.payload.scope = 'changed';
    expect(seen.map((heard) => heard.payload)).toEqual([job]);
  });

  test.each(UNWRITABLE)('with $name throws, and no listener hears it', ({ payload, reason }) => {
    const hub = new EventHub(new MemoryEventStore());
    const seen: HubEvent[] = [];
    hub.subscribe((event) => {
      seen.push(event);
    });
    const unwritable = { ...WORKSPACE, type: 'job.started', payload } as never;
    const send = (): HubEvent => hub.transient(unwritable);
    expect(send).toThrow('the event was not sent: its payload cannot be written as JSON: ');
    expect(send).toThrow(reason);
    expect(seen).toEqual([]);
  });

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
