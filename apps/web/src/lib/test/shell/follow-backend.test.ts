import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { WATCH_RETRY_MS } from '../../tools/shell/follow-backend.ts';
import { followBackend, NO_RESTARTS, trackRestarts } from '../../tools/shell/index.ts';
import type { BackendPhase, BackendState, BackendWatch, ShellFailure } from '../../types/shell.ts';
import { fakeShell, removeFakeShell } from '../fakes/fake-shell.ts';

const LOST: ShellFailure = { code: 'call_failed', detail: 'the waiting thread failed' };
const ENDED: ShellFailure = { code: 'ended', detail: 'exit code 1' };

type Ask = PromiseWithResolvers<unknown> & { command: string; args: unknown };

function state(
  phase: BackendPhase,
  revision: number,
  failure: ShellFailure | null = null,
): BackendState {
  return { revision, phase, failure };
}

function known(
  phase: BackendPhase,
  revision: number,
  failure: ShellFailure | null = null,
): BackendWatch {
  return { status: 'known', state: state(phase, revision, failure) };
}

function unknown(failure: ShellFailure): BackendWatch {
  return { status: 'unknown', failure };
}

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// A shell that holds every call until the test answers it.
function holdingShell(): Ask[] {
  const asks: Ask[] = [];
  fakeShell((command, args) => {
    const ask = { ...Promise.withResolvers<unknown>(), command, args };
    asks.push(ask);
    return ask.promise;
  });
  return asks;
}

function lastOf(asks: Ask[]): Ask {
  const ask = asks.at(-1);
  if (ask === undefined) {
    throw new Error('the shell was not asked');
  }
  return ask;
}

async function answer(asks: Ask[], value: BackendState): Promise<void> {
  lastOf(asks).resolve(value);
  await settle();
}

async function fail(asks: Ask[], failure: ShellFailure): Promise<void> {
  lastOf(asks).reject(failure);
  await settle();
}

async function advance(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  await settle();
}

// Every follower a test starts is stopped after it, so none asks in the next test.
const followers: { stop: () => void }[] = [];

function startFollowing(extra: (watch: BackendWatch) => void = () => {}) {
  const watches: BackendWatch[] = [];
  const follower = followBackend((watch) => {
    watches.push(structuredClone(watch));
    extra(watch);
  });
  followers.push(follower);
  return { follower, watches };
}

describe('followBackend', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    for (const { stop } of followers.splice(0)) {
      stop();
    }
    removeFakeShell();
    vi.useRealTimers();
  });

  test('the first ask names no revision, and each next one the revision it got', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();

    await answer(asks, state('starting', 1));
    await answer(asks, state('running', 4));

    expect(asks.map(({ command, args }) => ({ command, args }))).toEqual([
      { command: 'backend_state', args: { after: null } },
      { command: 'backend_state', args: { after: 1 } },
      { command: 'backend_state', args: { after: 4 } },
    ]);
    expect(watches).toEqual([known('starting', 1), known('running', 4)]);
  });

  test('the same state again is not reported, and is asked past', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();

    await answer(asks, state('stopped', 3, ENDED));
    await answer(asks, state('stopped', 3, ENDED));

    expect(watches).toEqual([known('stopped', 3, ENDED)]);
    expect(asks).toHaveLength(3);
  });

  test('the same revision with another failure is reported', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();
    const other = { ...ENDED, detail: 'exit code 2' };

    await answer(asks, state('stopped', 3, ENDED));
    await answer(asks, state('stopped', 3, other));

    expect(watches).toEqual([known('stopped', 3, ENDED), known('stopped', 3, other)]);
  });

  test('the same revision in another phase is reported', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();

    await answer(asks, state('starting', 1));
    await answer(asks, state('running', 1));

    expect(watches).toEqual([known('starting', 1), known('running', 1)]);
  });

  test('a handler that changes the watch it got does not make the same state new', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing((watch) => {
      if (watch.status === 'known') {
        watch.state.revision = 99;
      }
    });

    await answer(asks, state('running', 2));
    await answer(asks, state('running', 2));

    expect(watches).toEqual([known('running', 2)]);
    expect(asks.map(({ args }) => args)).toEqual([{ after: null }, { after: 2 }, { after: 2 }]);
  });

  test('a failed ask is unknown, and the next one comes 2 s later and names no revision', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();
    await answer(asks, state('running', 2));

    await fail(asks, LOST);
    expect(watches).toEqual([known('running', 2), unknown(LOST)]);

    await advance(WATCH_RETRY_MS - 1);
    expect(asks).toHaveLength(2);

    await advance(1);
    expect(WATCH_RETRY_MS).toBe(2_000);
    expect(asks.map(({ args }) => args)).toEqual([{ after: null }, { after: 2 }, { after: null }]);
  });

  test('a state that comes back after a failed ask is reported again', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();

    await answer(asks, state('running', 2));
    await fail(asks, LOST);
    await advance(WATCH_RETRY_MS);
    await answer(asks, state('running', 2));

    expect(watches).toEqual([known('running', 2), unknown(LOST), known('running', 2)]);
  });

  test('the same failure twice is reported once, and another one again', async () => {
    const asks = holdingShell();
    const { watches } = startFollowing();
    const other = { ...LOST, detail: 'another reason' };

    for (const failure of [LOST, LOST, other]) {
      await fail(asks, failure);
      await advance(WATCH_RETRY_MS);
    }

    expect(asks).toHaveLength(4);
    expect(watches).toEqual([unknown(LOST), unknown(other)]);
  });

  test('without the desktop program needs_program comes once, and nothing more is asked', async () => {
    const { watches } = startFollowing();
    await settle();
    expect(watches).toEqual([{ status: 'needs_program' }]);
    expect(vi.getTimerCount()).toBe(0);

    // An ask made from now on would reach this shell.
    const asks = holdingShell();
    await advance(WATCH_RETRY_MS);

    expect(asks).toEqual([]);
    expect(watches).toHaveLength(1);
  });

  test.each([
    { name: 'an answer', end: (asks: Ask[]) => answer(asks, state('stopped', 3)) },
    { name: 'a failure', end: (asks: Ask[]) => fail(asks, LOST) },
  ])(
    'after stop() during an ask $name is not reported, and nothing more is asked',
    async ({ end }) => {
      const asks = holdingShell();
      const { follower, watches } = startFollowing();
      await answer(asks, state('running', 2));

      follower.stop();
      await end(asks);
      await advance(WATCH_RETRY_MS);

      expect(watches).toEqual([known('running', 2)]);
      expect(asks).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test('stop() during the wait after a failed ask ends the wait', async () => {
    const asks = holdingShell();
    const { follower } = startFollowing();
    await fail(asks, LOST);
    expect(vi.getTimerCount()).toBe(1);

    follower.stop();

    expect(vi.getTimerCount()).toBe(0);
    await advance(WATCH_RETRY_MS);
    expect(asks).toHaveLength(1);
  });

  test.each([
    { name: 'a state', end: (asks: Ask[]) => answer(asks, state('running', 2)) },
    { name: 'a failure', end: (asks: Ask[]) => fail(asks, LOST) },
  ])('a handler that stops the follower at $name is its last ask', async ({ end }) => {
    const asks = holdingShell();
    const { follower } = startFollowing(() => {
      follower.stop();
    });

    await end(asks);
    expect(vi.getTimerCount()).toBe(0);

    await advance(WATCH_RETRY_MS);
    expect(asks).toHaveLength(1);
  });
});

describe('trackRestarts', () => {
  test.each([
    {
      name: 'a first start',
      watches: [known('starting', 1), known('running', 2)],
      restarts: 0,
    },
    {
      name: 'a start after a first one that failed',
      watches: [known('stopped', 1, ENDED), known('starting', 2), known('running', 3)],
      restarts: 1,
    },
    {
      name: 'a stop and a run whose start was not seen',
      watches: [known('running', 2), known('stopped', 3, ENDED), known('running', 5)],
      restarts: 1,
    },
    {
      name: 'a run lost from sight and seen again',
      watches: [known('running', 2), unknown(LOST), known('running', 2)],
      restarts: 0,
    },
    {
      name: 'another run after the shell was silent',
      watches: [known('running', 2), unknown(LOST), known('running', 5)],
      restarts: 1,
    },
    {
      name: 'a run after a stop, lost from sight and seen again',
      watches: [
        known('running', 2),
        known('stopped', 3, ENDED),
        known('running', 5),
        unknown(LOST),
        known('running', 5),
      ],
      restarts: 1,
    },
    {
      name: 'a stop that was seen only as stopping',
      watches: [
        known('running', 2),
        known('stopping', 3),
        known('starting', 5),
        known('running', 6),
      ],
      restarts: 1,
    },
    {
      name: 'two stops and two runs',
      watches: [
        known('running', 2),
        known('stopped', 3, ENDED),
        known('running', 5),
        known('stopped', 6, ENDED),
        known('starting', 7),
        known('running', 8),
      ],
      restarts: 2,
    },
    {
      name: 'a page opened during a stop, then a start',
      watches: [known('stopping', 3), known('starting', 5), known('running', 6)],
      restarts: 1,
    },
    {
      name: 'a first start that was stopped before it ran',
      watches: [
        known('starting', 1),
        known('stopping', 2),
        known('starting', 4),
        known('running', 5),
      ],
      restarts: 1,
    },
    {
      name: 'a second start seen right after the first',
      watches: [known('starting', 1), known('starting', 4), known('running', 5)],
      restarts: 1,
    },
    {
      name: 'a first start lost from sight and seen again',
      watches: [known('starting', 1), unknown(LOST), known('starting', 1), known('running', 2)],
      restarts: 0,
    },
    {
      name: 'a second start lost from sight and seen again',
      watches: [
        known('starting', 1),
        known('starting', 4),
        unknown(LOST),
        known('starting', 4),
        known('running', 5),
      ],
      restarts: 1,
    },
    {
      name: 'a start after a stop, lost from sight and seen again',
      watches: [
        known('stopping', 3),
        known('starting', 5),
        unknown(LOST),
        known('starting', 5),
        known('running', 6),
      ],
      restarts: 1,
    },
  ])('$name gives $restarts', ({ watches, restarts }) => {
    expect(watches.reduce(trackRestarts, NO_RESTARTS).restarts).toBe(restarts);
  });

  test('needs_program changes nothing', () => {
    const track = { restarts: 1, lastRunning: 5, lastStarting: 7, hasStopped: true };

    expect(trackRestarts(track, { status: 'needs_program' })).toEqual(track);
  });
});
