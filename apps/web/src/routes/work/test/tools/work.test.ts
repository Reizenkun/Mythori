import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type {
  EventsHandlers,
  ResyncReason,
  ServerEvent,
  StreamState,
} from '../../../../lib/types/events.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import { createWork } from '../../tools/work.svelte.ts';
import type { WorkDoors } from '../../types/work.ts';
import { snapshotOf } from '../fakes/snapshot.ts';

const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };
const REFUSED: Trouble = {
  status: 'refused',
  refusal: { httpStatus: 500, code: 'server.unexpected', details: {} },
};

const WAITING: StreamState = { status: 'waiting', reason: { kind: 'silent' }, attempt: 1 };

const RESYNC_REASONS: ResyncReason[] = [
  'connected',
  'event_unread',
  'expired',
  'unknown',
  'unreadable',
];

function good(snapshot: RunSnapshot): ApiAnswer<RunSnapshot> {
  return { status: 'ok', value: snapshot };
}

function eventOf(channel: string, id: number | null): ServerEvent {
  return {
    id,
    channel,
    type: 'run.state',
    payload: { runId: 1, state: 'paused' },
    createdAt: 1_796_185_571_949,
  };
}

// Moves the clock and lets every promise reaction run.
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

// Stand-in doors: each reading stays out until the test gives its answer, and the test tells the
// page what the stream brings.
function heldDoors() {
  const readings: (PromiseWithResolvers<ApiAnswer<RunSnapshot>> & { signal: AbortSignal })[] = [];
  const followed: EventsHandlers[] = [];
  const stop = vi.fn();
  const snapshotAt = vi.fn();
  const doors: WorkDoors = {
    snapshot: (signal) => {
      const reading = { ...Promise.withResolvers<ApiAnswer<RunSnapshot>>(), signal };
      readings.push(reading);
      return reading.promise;
    },
    follow: (handlers) => {
      followed.push(handlers);
      return {
        // Like the real follower, it tells the page of its own stop.
        stop: () => {
          stop();
          handlers.onState({ status: 'stopped' });
        },
        snapshotAt,
      };
    },
  };
  const reading = (index: number) => {
    const asked = readings[index];
    if (asked === undefined) {
      throw new Error(`${readings.length} readings were asked, and ${index} is not among them`);
    }
    return asked;
  };
  return {
    doors,
    readings,
    followed,
    stop,
    snapshotAt,
    reading,
    /** Answers one reading, the first being 0, and waits until the answer is taken. */
    give: async (index: number, answer: ApiAnswer<RunSnapshot>): Promise<void> => {
      reading(index).resolve(answer);
      await pass(0);
    },
    /** What the page does with the stream it follows. */
    stream: (): EventsHandlers => {
      const [handlers] = followed;
      if (handlers === undefined) {
        throw new Error('The stream is not followed yet.');
      }
      return handlers;
    },
  };
}

function fresh() {
  const held = heldDoors();
  return { ...held, work: createWork(held.doors) };
}

// The work after its first reading ended with this answer, and after the gap: a next ask is
// served at once.
async function afterFirst(answer: ApiAnswer<RunSnapshot>) {
  const opened = fresh();
  opened.work.start();
  await opened.give(0, answer);
  await pass(REREAD_GAP_MS);
  expect(opened.readings).toHaveLength(1);
  return opened;
}

// Whether the promise has resolved.
function watched(promise: Promise<void>) {
  const watch = { hasEnded: false };
  promise.then(() => {
    watch.hasEnded = true;
  });
  return watch;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('start()', () => {
  test('follows the stream and reads the snapshot at once, before any frame', () => {
    const { work, followed, readings } = fresh();
    expect(work.stream).toEqual({ status: 'connecting' });
    expect(work.snapshot).toEqual({ step: 'loading' });
    expect(work.isReading).toBe(false);
    expect(followed).toHaveLength(0);
    expect(readings).toHaveLength(0);

    work.start();

    expect(followed).toHaveLength(1);
    expect(readings).toHaveLength(1);
    expect(work.stream).toEqual({ status: 'connecting' });
    expect(work.snapshot).toEqual({ step: 'loading' });
  });

  test('twice follows once and reads once', async () => {
    const { work, followed, readings, give } = fresh();

    work.start();
    work.start();
    await give(0, good(snapshotOf(null)));
    await pass(60_000);

    expect(followed).toHaveLength(1);
    expect(readings).toHaveLength(1);
  });
});

describe('a reading', () => {
  test('that is good is shown, and the stream goes on from its last event', async () => {
    const { work, give, snapshotAt } = fresh();
    work.start();
    const snapshot = snapshotOf('running', 12);

    await give(0, good(snapshot));

    expect(work.snapshot).toEqual({ step: 'shown', snapshot, stale: null });
    expect(snapshotAt.mock.calls).toEqual([[12]]);
  });

  test.each(RESYNC_REASONS)('is asked by the resync %s', async (reason) => {
    const { readings, stream } = await afterFirst(good(snapshotOf(null)));

    stream().onResync(reason);

    expect(readings).toHaveLength(2);
  });

  test('is asked again by a connection made while the first is still out', async () => {
    const { work, readings, stream, give } = fresh();
    work.start();
    stream().onResync('connected');
    expect(readings).toHaveLength(1);

    await give(0, good(snapshotOf(null)));
    await pass(REREAD_GAP_MS);
    expect(readings).toHaveLength(2);
    await give(1, good(snapshotOf('running')));

    expect(work.snapshot).toEqual({
      step: 'shown',
      snapshot: snapshotOf('running'),
      stale: null,
    });
  });

  test('that is the first and fails leaves nothing to show, and reread() then shows', async () => {
    const { work, give, snapshotAt } = await afterFirst(TIMEOUT);
    expect(work.snapshot).toEqual({ step: 'failed', trouble: TIMEOUT });
    expect(snapshotAt).not.toHaveBeenCalled();

    work.reread();
    await give(1, good(snapshotOf('paused')));

    expect(work.snapshot).toEqual({ step: 'shown', snapshot: snapshotOf('paused'), stale: null });
  });

  test('that fails later keeps the last good one, and the next good one clears it', async () => {
    const { work, give, snapshotAt } = await afterFirst(good(snapshotOf('running', 3)));

    work.reread();
    await give(1, TIMEOUT);
    expect(work.snapshot).toEqual({
      step: 'shown',
      snapshot: snapshotOf('running', 3),
      stale: TIMEOUT,
    });
    expect(snapshotAt).toHaveBeenCalledTimes(1);

    await pass(REREAD_GAP_MS);
    work.reread();
    await give(2, REFUSED);
    expect(work.snapshot).toMatchObject({ step: 'shown', stale: REFUSED });

    await pass(REREAD_GAP_MS);
    work.reread();
    await give(3, good(snapshotOf('ended', 7)));
    expect(work.snapshot).toEqual({
      step: 'shown',
      snapshot: snapshotOf('ended', 7),
      stale: null,
    });
  });

  test.each([
    { name: 'a good', answer: good(snapshotOf(null)) },
    { name: 'a failed', answer: TIMEOUT },
  ])('is told as out until $name answer', async ({ answer }) => {
    const { work, give } = fresh();
    work.start();
    expect(work.isReading).toBe(true);
    await give(0, answer);
    expect(work.isReading).toBe(false);

    await pass(REREAD_GAP_MS);
    work.reread();
    expect(work.isReading).toBe(true);
    await give(1, answer);

    expect(work.isReading).toBe(false);
  });
});

describe('the stream', () => {
  test('is kept as the follower tells it', () => {
    const { work, stream } = fresh();
    work.start();

    stream().onState({ status: 'live' });
    expect(work.stream).toEqual({ status: 'live' });
    stream().onState(WAITING);

    expect(work.stream).toEqual(WAITING);
  });

  test.each([
    { channel: 'work', id: 5, readingsAsked: 1 },
    { channel: 'work', id: null, readingsAsked: 1 },
    { channel: 'elsewhere', id: 5, readingsAsked: 0 },
    { channel: 'elsewhere', id: null, readingsAsked: 1 },
  ])(
    'an event of the channel $channel with the id $id asks $readingsAsked',
    async ({ channel, id, readingsAsked }) => {
      const { readings, stream, give } = await afterFirst(good(snapshotOf('running')));

      stream().onEvent(eventOf(channel, id));

      expect(readings).toHaveLength(1 + readingsAsked);
      if (readingsAsked > 0) {
        await give(1, good(snapshotOf('paused')));
      }
      await pass(60_000);
      expect(readings).toHaveLength(1 + readingsAsked);
    },
  );
});

describe('reread()', () => {
  test('is pending while its reading is out and resolves when it ends', async () => {
    const { work, give } = await afterFirst(good(snapshotOf(null)));

    const reread = watched(work.reread());
    await pass(REREAD_GAP_MS * 2);
    expect(reread.hasEnded).toBe(false);

    await give(1, TIMEOUT);

    expect(reread.hasEnded).toBe(true);
  });

  test('called during a reading resolves only at the end of the next one', async () => {
    const { work, readings, give } = fresh();
    work.start();
    const reread = watched(work.reread());

    await give(0, good(snapshotOf(null)));
    await pass(REREAD_GAP_MS);
    expect(readings).toHaveLength(2);
    expect(reread.hasEnded).toBe(false);

    await give(1, good(snapshotOf(null)));

    expect(reread.hasEnded).toBe(true);
  });

  test('before start() resolves and reads nothing', async () => {
    const { work, readings } = fresh();

    const reread = watched(work.reread());
    await pass(60_000);

    expect(reread.hasEnded).toBe(true);
    expect(readings).toHaveLength(0);
  });
});

describe('stop()', () => {
  test.each([
    { name: 'a good answer', answer: good(snapshotOf('running')) },
    { name: 'a failed one', answer: TIMEOUT },
  ])('aborts the reading that is out, and $name after it changes nothing', async ({ answer }) => {
    const { work, reading, give, stop, snapshotAt } = fresh();
    work.start();
    expect(reading(0).signal.aborted).toBe(false);

    work.stop();
    work.stop();
    expect(reading(0).signal.aborted).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
    await give(0, answer);

    expect(work.snapshot).toEqual({ step: 'loading' });
    expect(snapshotAt).not.toHaveBeenCalled();
  });

  test('what the stream tells after it changes nothing and asks nothing', async () => {
    const { work, readings, stream } = await afterFirst(good(snapshotOf('running')));
    stream().onState(WAITING);

    work.stop();
    stream().onState({ status: 'live' });
    stream().onResync('connected');
    stream().onEvent(eventOf('work', 5));
    await pass(60_000);

    expect(work.stream).toEqual(WAITING);
    expect(work.snapshot).toMatchObject({ step: 'shown', stale: null });
    expect(readings).toHaveLength(1);
  });

  test('start() and reread() after it call nothing and resolve', async () => {
    const { work, readings, followed } = await afterFirst(good(snapshotOf('running')));

    work.stop();
    work.start();
    const reread = watched(work.reread());
    await pass(60_000);

    expect(reread.hasEnded).toBe(true);
    expect(followed).toHaveLength(1);
    expect(readings).toHaveLength(1);
  });

  test('before start() leaves nothing to start', async () => {
    const { work, readings, followed } = fresh();

    work.stop();
    work.start();
    await pass(60_000);

    expect(followed).toHaveLength(0);
    expect(readings).toHaveLength(0);
  });
});
