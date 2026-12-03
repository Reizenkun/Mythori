import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { followEvents, LONGEST_RETRY_MS } from '../../tools/events/follow.ts';
import type { EventsFollower, EventsHandlers, StreamState } from '../../types/events.ts';
import { fakeStream, stubFetch } from '../fakes/fake-fetch.ts';

const CREATED_AT = 1796185571949;

const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;
const STORED = `id: 4\nevent: job.split\ndata: {"id":4,"channel":"work","type":"job.split","payload":{"id":7,"halves":[8,9]},"createdAt":${CREATED_AT}}\n\n`;
const FLEETING = `event: job.started\ndata: {"id":null,"channel":"work","type":"job.started","payload":{"id":7,"kind":"translate","scope":"scene"},"createdAt":${CREATED_AT}}\n\n`;
const UNKNOWN_STORED = `id: 9\nevent: job.renamed\ndata: {"id":9,"channel":"work","type":"job.renamed","payload":{"id":7},"createdAt":${CREATED_AT}}\n\n`;
const RESET = 'event: events.reset\ndata: {"reason":"expired"}\n\n';

type FetchAnswer = Parameters<typeof stubFetch>[0];
type FetchCalls = ReturnType<typeof stubFetch>;
type FakeStream = ReturnType<typeof fakeStream>;

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function unreachable(): Promise<Response> {
  return Promise.reject(new TypeError('fetch failed'));
}

function stalled(): Promise<Response> {
  return new Promise(() => {});
}

// A connection that sends these chunks and ends.
function sent(...chunks: string[]): FetchAnswer {
  return (call) => {
    const stream = fakeStream(call);
    for (const chunk of chunks) {
      stream.send(chunk);
    }
    stream.end();
    return stream.response;
  };
}

// The backend answers each connection in turn; the last answer stands for every later one.
function connections(...answers: FetchAnswer[]): FetchCalls {
  let index = 0;
  return stubFetch((call) => {
    const answer = answers[Math.min(index, answers.length - 1)];
    index += 1;
    if (answer === undefined) {
      throw new Error('A test names at least one answer.');
    }
    return answer(call);
  });
}

function lastEventIds(calls: FetchCalls): (string | null)[] {
  return calls.map((call) => call.headers.get('last-event-id'));
}

function stateText(state: StreamState): string {
  return state.status === 'waiting'
    ? `waiting ${state.reason.kind} ${state.attempt}`
    : state.status;
}

// Every follower a test starts is stopped after it, so none reads into the next test.
const followers: EventsFollower[] = [];

// Follows the stream and writes every handler's call into one log, in order.
function startFollowing(extra: Partial<EventsHandlers> = {}) {
  const log: string[] = [];
  const states: StreamState[] = [];
  const follower = followEvents({
    onEvent: (event) => {
      log.push(`event ${event.type} ${event.id}`);
      extra.onEvent?.(event);
    },
    onResync: (reason) => {
      log.push(`resync ${reason}`);
      extra.onResync?.(reason);
    },
    onState: (state) => {
      log.push(stateText(state));
      states.push(state);
      extra.onState?.(state);
    },
  });
  followers.push(follower);
  return { follower, log, states };
}

// Moves to the next connection: one wait, however long, is over.
async function retry(): Promise<void> {
  vi.advanceTimersByTime(LONGEST_RETRY_MS);
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  for (const follower of followers.splice(0)) {
    follower.stop();
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the states', () => {
  test('connecting, live at the first frame, waiting at each break, stopped at the stop', async () => {
    connections(sent(PING), unreachable, stalled);
    const { follower, log } = startFollowing();
    expect(log).toEqual(['connecting']);
    await settle();

    await retry();
    await retry();
    follower.stop();

    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'waiting ended 1',
      'waiting unreachable 2',
      'stopped',
    ]);
  });

  test('a resync on the first frame of every connection, once each', async () => {
    connections(sent(PING, PING), sent(STORED, PING), stalled);
    const { log } = startFollowing();
    await settle();

    await retry();

    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'waiting ended 1',
      'live',
      'resync connected',
      'event job.split 4',
      'waiting ended 1',
    ]);
  });
});

describe('the position', () => {
  test('a reconnection carries the last stored id, and the first none', async () => {
    const calls = connections(sent(STORED), stalled);
    startFollowing();
    await settle();

    await retry();

    expect(lastEventIds(calls)).toEqual([null, '4']);
  });

  test('a fleeting event does not move it', async () => {
    const calls = connections(sent(STORED, FLEETING), stalled);
    const { log } = startFollowing();
    await settle();

    await retry();

    expect(log).toContain('event job.started null');
    expect(lastEventIds(calls)).toEqual([null, '4']);
  });

  test('a stored event of a type the page does not know moves it, and is not delivered', async () => {
    const calls = connections(sent(STORED, UNKNOWN_STORED), stalled);
    const { log } = startFollowing();
    await settle();

    await retry();

    expect(log.filter((entry) => entry.startsWith('event'))).toEqual(['event job.split 4']);
    expect(lastEventIds(calls)).toEqual([null, '9']);
  });

  test('a reset drops it, and the next connection has none until snapshotAt', async () => {
    const calls = connections(sent(STORED, RESET), sent(), stalled);
    const { follower, log } = startFollowing();
    await settle();

    await retry();
    follower.snapshotAt(12);
    await retry();

    expect(log.slice(0, 5)).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'resync expired',
    ]);
    expect(lastEventIds(calls)).toEqual([null, null, '12']);
  });

  test('snapshotAt is ignored while a position is known', async () => {
    const calls = connections(sent(STORED), stalled);
    const { follower } = startFollowing();
    await settle();

    follower.snapshotAt(12);
    await retry();

    expect(lastEventIds(calls)).toEqual([null, '4']);
  });
});

describe('the retries', () => {
  test('the wait doubles from the first to the longest, and starts again after live', async () => {
    const failures = Array.from({ length: 7 }, () => unreachable);
    const calls = connections(...failures, sent(PING), unreachable);
    const { log } = startFollowing();
    await settle();
    const delays = [500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000, 500, 1_000];

    for (const delay of delays) {
      const asked = calls.length;
      vi.advanceTimersByTime(delay - 1);
      await settle();
      expect(calls).toHaveLength(asked);

      vi.advanceTimersByTime(1);
      await settle();
      expect(calls).toHaveLength(asked + 1);
    }

    expect(log.filter((entry) => entry.startsWith('waiting'))).toEqual([
      'waiting unreachable 1',
      'waiting unreachable 2',
      'waiting unreachable 3',
      'waiting unreachable 4',
      'waiting unreachable 5',
      'waiting unreachable 6',
      'waiting unreachable 7',
      'waiting ended 1',
      'waiting unreachable 2',
      'waiting unreachable 3',
    ]);
  });
});

describe("the page's handlers", () => {
  test('a throw of onEvent ends the connection as a handler break, past the event', async () => {
    const calls = connections(sent(STORED, FLEETING), stalled);
    const { log, states } = startFollowing({
      onEvent: () => {
        throw new Error('the page failed');
      },
    });
    await settle();

    await retry();

    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'waiting handler 1',
    ]);
    expect(states[2]).toEqual({
      status: 'waiting',
      reason: { kind: 'handler', detail: 'the page failed' },
      attempt: 1,
    });
    expect(lastEventIds(calls)).toEqual([null, '4']);
  });

  test('a throw of onResync ends the connection as a handler break', async () => {
    const calls = connections(sent(STORED), stalled);
    const { log } = startFollowing({
      onResync: () => {
        throw new Error('the snapshot failed');
      },
    });
    await settle();

    await retry();

    expect(log).toEqual(['connecting', 'live', 'resync connected', 'waiting handler 1']);
    expect(lastEventIds(calls)).toEqual([null, null]);
  });

  test('a throw of onState is dropped, and the stream goes on', async () => {
    connections(sent(STORED, FLEETING), stalled);
    const { log } = startFollowing({
      onState: () => {
        throw new Error('the view failed');
      },
    });
    await settle();

    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'event job.started null',
      'waiting ended 1',
    ]);
  });
});

describe('the stop', () => {
  test('a stop while connecting aborts the connection, once, and leaves no timer', async () => {
    const calls = connections(stalled);
    const { follower, log } = startFollowing();
    await settle();

    follower.stop();
    follower.stop();
    await settle();

    expect(log).toEqual(['connecting', 'stopped']);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a stop while live aborts the connection and leaves no timer', async () => {
    const streams: FakeStream[] = [];
    const calls = connections((call) => {
      const stream = fakeStream(call);
      streams.push(stream);
      return stream.response;
    });
    const { follower, log } = startFollowing();
    await settle();
    streams[0]?.send(PING);
    await settle();

    follower.stop();
    await settle();

    expect(log).toEqual(['connecting', 'live', 'resync connected', 'stopped']);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a stop during the wait ends it, and nothing is asked after', async () => {
    const calls = connections(unreachable);
    const { follower, log } = startFollowing();
    await settle();

    follower.stop();
    expect(vi.getTimerCount()).toBe(0);
    await retry();

    expect(log).toEqual(['connecting', 'waiting unreachable 1', 'stopped']);
    expect(calls).toHaveLength(1);
  });

  test('no handler is called after a stop, a frame already read included', async () => {
    // One chunk: the second frame is read before the stop's abort reaches the body.
    connections(sent(`${STORED}${FLEETING}`), stalled);
    let follower: EventsFollower | undefined;
    const following = startFollowing({
      onEvent: () => {
        follower?.stop();
      },
    });
    follower = following.follower;
    await settle();
    await retry();

    expect(following.log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'stopped',
    ]);
  });
});
