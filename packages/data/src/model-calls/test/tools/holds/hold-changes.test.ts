import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { EventStore, NewEvent } from '../../../../events/index.ts';
import {
  EventHub,
  EventNotStoredError,
  EventOutcomeUnknownError,
} from '../../../../events/index.ts';
import {
  createHoldChanges,
  HOLD_EVENT_WAIT_MS,
  HOLD_TURN_WAIT_MS,
  tellReleased,
} from '../../../tools/hold-changes.ts';
import type { ChangeEnd, HoldEvent, Role } from '../../../types/role-holds.ts';

const WORKSPACE = '00000000-0000-4000-8000-00000000000a';
const ROLE: Role = { workspaceId: WORKSPACE, field: 'middle' };
const HELD: HoldEvent = { type: 'role.hold', reason: 'timeout' };
const RELEASED: HoldEvent = { type: 'role.released' };
const DONE: ChangeEnd = { kind: 'done' };

/** The events of ROLE as the store gets them. */
const HELD_ROW: NewEvent = {
  workspaceId: WORKSPACE,
  channel: 'work',
  type: 'role.hold',
  payload: { field: 'middle', reason: 'timeout' },
};
const RELEASED_ROW: NewEvent = {
  ...HELD_ROW,
  type: 'role.released',
  payload: { field: 'middle' },
};

const LATE_WORDS =
  'the event role.hold of middle may not have been stored: no answer came within 15000 ms; it may still be stored later';
const TURN_WORDS = `the hold of middle of workspace ${WORKSPACE} did not get its turn within 30000 ms`;

function unused(): never {
  throw new Error('a change makes no such call of the store');
}

/** A store that keeps what it stored; an insert waits for the answer the test holds for it. */
class KeepingStore implements EventStore {
  readonly stored: NewEvent[] = [];
  readonly #holds: Promise<void>[] = [];
  readonly page = unused;
  readonly bounds = unused;
  readonly prune = unused;

  /** Holds the next insert not held yet until the test settles what this gives. */
  hold(): PromiseWithResolvers<void> {
    const answer = Promise.withResolvers<void>();
    this.#holds.push(answer.promise);
    return answer;
  }

  async insert(event: NewEvent): Promise<{ id: number; createdAt: number }> {
    await this.#holds.shift();
    this.stored.push(event);
    return { id: this.stored.length, createdAt: 0 };
  }
}

/** The changes over a real hub, and the faults they told. */
function bench() {
  const store = new KeepingStore();
  const faults: { message: string; cause: unknown }[] = [];
  const changes = createHoldChanges({
    hub: new EventHub(store),
    onFault: (fault) => {
      faults.push(fault);
    },
  });
  return { store, faults, changes };
}

/** A write that gives the event when the test lets it. */
function heldWrite(event: HoldEvent | null = null) {
  const written = Promise.withResolvers<void>();
  const write = vi.fn(async () => {
    await written.promise;
    return event;
  });
  return { write, end: written.resolve };
}

/** A wait of that much fake time. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** What the change ended with, null while it has not. */
function endOf(change: Promise<ChangeEnd>): () => ChangeEnd | null {
  let ended: ChangeEnd | null = null;
  void change.then((end) => {
    ended = end;
  });
  return () => ended;
}

/** Moves the fake time on and lets what waits for no timer run. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await turn();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a change', () => {
  test.each([
    { case: 'that places a hold: the event names its reason', event: HELD, rows: [HELD_ROW] },
    { case: 'that releases a hold: the event', event: RELEASED, rows: [RELEASED_ROW] },
    { case: 'that wrote nothing: no event', event: null, rows: [] },
  ])('$case, and no timer is left', async ({ event, rows }) => {
    const { store, faults, changes } = bench();
    expect(await changes.change(ROLE, async () => event)).toEqual(DONE);
    expect(store.stored).toEqual(rows);
    expect(faults).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([
    { case: 'an error', thrown: new Error('the write was refused') },
    { case: 'a string', thrown: 'refused' },
    { case: 'undefined', thrown: undefined },
  ])(
    'whose write throws $case gives it back, tells no fault, and the next one runs',
    async ({ thrown }) => {
      const { store, faults, changes } = bench();
      const end = await changes.change(ROLE, async () => {
        throw thrown;
      });
      expect(end).toStrictEqual({ kind: 'not_written', error: thrown });
      expect(end.kind === 'not_written' && end.error).toBe(thrown);
      expect(store.stored).toEqual([]);
      expect(faults).toEqual([]);
      expect(await changes.change(ROLE, async () => RELEASED)).toEqual(DONE);
      expect(store.stored).toEqual([RELEASED_ROW]);
    },
  );

  test('whose role and event are changed meanwhile is told as they were', async () => {
    const { store, faults, changes } = bench();
    const insert = store.hold();
    const role = { ...ROLE };
    const event = { ...HELD };
    const written = heldWrite(event);
    const change = changes.change(role, written.write);
    role.workspaceId = 'another workspace';
    role.field = 'strong';
    written.end();
    await turn();
    event.type = 'role.released' as 'role.hold';
    event.reason = 'another reason';
    await advance(HOLD_EVENT_WAIT_MS);
    expect(await change).toEqual(DONE);
    expect(faults).toStrictEqual([{ message: LATE_WORDS, cause: undefined }]);
    insert.resolve();
    await turn();
    expect(store.stored).toEqual([HELD_ROW]);
  });
});

describe('the order of changes', () => {
  test("of one role: a write waits until the event of the one before it is stored, and the store's order is theirs", async () => {
    const { store, changes } = bench();
    const insert = store.hold();
    const first = changes.change(ROLE, async () => HELD);
    const write = vi.fn(async () => RELEASED);
    const second = changes.change(ROLE, write);
    await turn();
    expect(write).not.toHaveBeenCalled();
    insert.resolve();
    expect(await Promise.all([first, second])).toEqual([DONE, DONE]);
    expect(write).toHaveBeenCalledOnce();
    expect(store.stored).toEqual([HELD_ROW, RELEASED_ROW]);
  });

  test('of one role: one made after the first has ended waits for the second, still running', async () => {
    const { changes } = bench();
    const first = changes.change(ROLE, async () => null);
    const { write: secondWrite, end } = heldWrite();
    const second = changes.change(ROLE, secondWrite);
    expect(await first).toEqual(DONE);
    await turn();
    expect(secondWrite).toHaveBeenCalledOnce();
    expect(changes.open()).toBe(1);
    const write = vi.fn(async () => null);
    const third = changes.change(ROLE, write);
    await turn();
    expect(write).not.toHaveBeenCalled();
    end();
    expect(await Promise.all([second, third])).toEqual([DONE, DONE]);
  });

  test.each<{ case: string; other: Role }>([
    { case: 'the same field of two workspaces', other: { ...ROLE, workspaceId: 'another' } },
    { case: 'two fields of one workspace', other: { ...ROLE, field: 'strong' } },
  ])('of $case: neither waits for the other', async ({ other }) => {
    const { store, changes } = bench();
    const insert = store.hold();
    const first = changes.change(ROLE, async () => HELD);
    const write = vi.fn(async () => RELEASED);
    const second = changes.change(other, write);
    await turn();
    expect(store.stored).toEqual([]);
    expect(write).toHaveBeenCalledOnce();
    expect(changes.open()).toBe(2);
    insert.resolve();
    expect(await Promise.all([first, second])).toEqual([DONE, DONE]);
  });

  test('counts the roles with a change that has not ended', async () => {
    const { changes } = bench();
    expect(changes.open()).toBe(0);
    const { write, end } = heldWrite();
    const change = changes.change(ROLE, write);
    await turn();
    expect(changes.open()).toBe(1);
    end();
    await change;
    await turn();
    expect(changes.open()).toBe(0);
  });
});

describe('an event not known to be stored', () => {
  test.each([
    {
      name: 'the store refuses it',
      error: new EventNotStoredError('the table is full', new Error('the table is full')),
      told: 'was not stored: the table is full',
    },
    {
      name: 'the store gives its insert up',
      error: new Error("the event's insert did not answer within 4000 ms"),
      told: "was not stored: the event's insert did not answer within 4000 ms",
    },
    {
      name: 'its commit brings no success',
      error: new EventOutcomeUnknownError('its commit did not answer within 4000 ms'),
      told: 'may not have been stored: its commit did not answer within 4000 ms',
    },
  ])('because $name: one fault with its reason once, and the next change runs', async (row) => {
    const { error, told } = row;
    const { store, faults, changes } = bench();
    const insert = store.hold();
    const change = changes.change(ROLE, async () => HELD);
    await turn();
    insert.reject(error);
    expect(await change).toEqual(DONE);
    const message = `the event role.hold of middle ${told}`;
    expect(faults).toStrictEqual([{ message, cause: error }]);
    expect(await changes.change(ROLE, async () => RELEASED)).toEqual(DONE);
    expect(store.stored).toEqual([RELEASED_ROW]);
  });

  test('because the publish throws at the call: one fault', async () => {
    const error = new Error('the hub is closed');
    const onFault = vi.fn();
    const publish = (): never => {
      throw error;
    };
    const changes = createHoldChanges({ hub: { publish }, onFault });
    expect(await changes.change(ROLE, async () => RELEASED)).toEqual(DONE);
    const message = 'the event role.released of middle was not stored: the hub is closed';
    expect(onFault.mock.calls).toStrictEqual([[{ message, cause: error }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('in time: one fault at the limit, and none for a refusal that comes later', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      const { store, faults, changes } = bench();
      const insert = store.hold();
      const ended = endOf(changes.change(ROLE, async () => HELD));
      await turn();
      await advance(HOLD_EVENT_WAIT_MS - 1);
      expect(faults).toEqual([]);
      expect(ended()).toBeNull();
      await advance(1);
      expect(faults).toStrictEqual([{ message: LATE_WORDS, cause: undefined }]);
      expect(ended()).toEqual(DONE);
      insert.reject(new Error('refused at last'));
      // A rejection nobody handles is told after the turn it was made in.
      await turn();
      await turn();
      expect(faults).toHaveLength(1);
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  test('and a sink of faults that throws: the change ends all the same', async () => {
    const hub = new EventHub(new KeepingStore());
    vi.spyOn(hub, 'publish').mockRejectedValue(new Error('refused'));
    const onFault = vi.fn(() => {
      throw new Error('the sink failed');
    });
    const changes = createHoldChanges({ hub, onFault });
    expect(await changes.change(ROLE, async () => HELD)).toEqual(DONE);
    expect(onFault).toHaveBeenCalledOnce();
  });

  test('and an async sink of faults that rejects: the change ends, and nothing is left unheard', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      const hub = new EventHub(new KeepingStore());
      vi.spyOn(hub, 'publish').mockRejectedValue(new Error('refused'));
      const told: string[] = [];
      // A plain function: a mock follows the promise it gives, and its rejection would be heard.
      const onFault = async ({ message }: { message: string }): Promise<void> => {
        told.push(message);
        throw new Error('the sink failed');
      };
      const changes = createHoldChanges({ hub, onFault });
      expect(await changes.change(ROLE, async () => HELD)).toEqual(DONE);
      expect(told).toEqual(['the event role.hold of middle was not stored: refused']);
      await turn();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});

describe('a hold removed by a save', () => {
  test('is told once to the work channel, with its field', async () => {
    const store = new KeepingStore();
    const onFault = vi.fn();
    await tellReleased({ hub: new EventHub(store), onFault }, ROLE);
    expect(store.stored).toEqual([RELEASED_ROW]);
    expect(onFault).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('whose event is refused: one fault, and nothing is left unheard', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      const error = new Error('refused');
      const faults: { message: string; cause: unknown }[] = [];
      const onFault = (fault: { message: string; cause: unknown }): void => {
        faults.push(fault);
      };
      // A plain function: a mock follows the promise it gives, and its rejection would be heard.
      const publish = async (): Promise<never> => {
        throw error;
      };
      await tellReleased({ hub: { publish }, onFault }, ROLE);
      const message = 'the event role.released of middle was not stored: refused';
      expect(faults).toStrictEqual([{ message, cause: error }]);
      await turn();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  test('whose event is never answered: one fault at the limit, and the telling ends', async () => {
    const onFault = vi.fn();
    const publish = (): Promise<never> => new Promise(() => {});
    let isEnded = false;
    const telling = tellReleased({ hub: { publish }, onFault }, ROLE).then(() => {
      isEnded = true;
    });
    await advance(HOLD_EVENT_WAIT_MS - 1);
    expect(onFault).not.toHaveBeenCalled();
    expect(isEnded).toBe(false);
    await advance(1);
    expect(onFault).toHaveBeenCalledOnce();
    expect(isEnded).toBe(true);
    await telling;
  });
});

describe('a turn that does not come', () => {
  test('within the limit: the change is not written, then or later', async () => {
    const { store, faults, changes } = bench();
    const first = heldWrite();
    const firstChange = changes.change(ROLE, first.write);
    const write = vi.fn(async () => RELEASED);
    const ended = endOf(changes.change(ROLE, write));
    await turn();
    await advance(HOLD_TURN_WAIT_MS - 1);
    expect(ended()).toBeNull();
    await advance(1);
    expect(ended()).toStrictEqual({ kind: 'not_written', error: new Error(TURN_WORDS) });
    first.end();
    expect(await firstChange).toEqual(DONE);
    await turn();
    expect(write).not.toHaveBeenCalled();
    expect(store.stored).toEqual([]);
    expect(faults).toEqual([]);
    expect(changes.open()).toBe(0);
  });

  test('lets no later change pass the one still running', async () => {
    const { changes } = bench();
    const first = heldWrite();
    void changes.change(ROLE, first.write);
    const dropped = changes.change(ROLE, async () => null);
    await turn();
    await advance(HOLD_TURN_WAIT_MS);
    expect((await dropped).kind).toBe('not_written');
    expect(changes.open()).toBe(1);
    const write = vi.fn(async () => null);
    const third = changes.change(ROLE, write);
    await turn();
    expect(write).not.toHaveBeenCalled();
    expect(changes.open()).toBe(1);
    first.end();
    expect(await third).toEqual(DONE);
    expect(write).toHaveBeenCalledOnce();
  });

  test('is all the limit covers: a slow write and a slow event after a long wait are done', async () => {
    const { store, faults, changes } = bench();
    void changes.change(ROLE, async () => {
      await pause(20_000);
      return null;
    });
    const insert = store.hold();
    const ended = endOf(
      changes.change(ROLE, async () => {
        await pause(14_000);
        return HELD;
      }),
    );
    await turn();
    await advance(20_000);
    await advance(14_000);
    await advance(14_000);
    expect(ended()).toBeNull();
    insert.resolve();
    await turn();
    expect(ended()).toEqual(DONE);
    expect(store.stored).toEqual([HELD_ROW]);
    expect(faults).toEqual([]);
  });
});
