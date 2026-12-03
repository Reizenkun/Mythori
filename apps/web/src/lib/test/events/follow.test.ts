import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { followEvents, LONGEST_RETRY_MS, STEADY_MS } from '../../tools/events/follow.ts';
import type { EventsFollower, EventsHandlers, StreamState } from '../../types/events.ts';
import { fakeStream, stubFetch } from '../fakes/fake-fetch.ts';

const CREATED_AT = 1796185571949;

const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;
const STORED = `id: 4\nevent: job.split\ndata: {"id":4,"channel":"work","type":"job.split","payload":{"id":7,"halves":[8,9]},"createdAt":${CREATED_AT}}\n\n`;
const FLEETING = `event: job.started\ndata: {"id":null,"channel":"work","type":"job.started","payload":{"id":7,"kind":"translate","scope":"scene"},"createdAt":${CREATED_AT}}\n\n`;
const STORED_6 = `id: 6\nevent: job.split\ndata: {"id":6,"channel":"work","type":"job.split","payload":{"id":8,"halves":[10,11]},"createdAt":${CREATED_AT}}\n\n`;
const UNKNOWN_STORED = `id: 9\nevent: job.renamed\ndata: {"id":9,"channel":"work","type":"job.renamed","payload":{"id":7},"createdAt":${CREATED_AT}}\n\n`;
const UNKNOWN_FLEETING = `event: job.renamed\ndata: {"id":null,"channel":"work","type":"job.renamed","payload":{"id":7},"createdAt":${CREATED_AT}}\n\n`;
// A stored job.failed without its code: the type is known, its schema refuses the payload.
const FAILED_WITHOUT_CODE = `id: 5\nevent: job.failed\ndata: {"id":5,"channel":"work","type":"job.failed","payload":{"id":7,"kind":"translate","scope":"scene","isFinal":false},"createdAt":${CREATED_AT}}\n\n`;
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

// A connection whose body the test writes as it goes.
function written() {
  const streams: FakeStream[] = [];
  const answer: FetchAnswer = (call) => {
    const stream = fakeStream(call);
    streams.push(stream);
    return stream.response;
  };
  const body = (): FakeStream => {
    const [stream] = streams;
    if (stream === undefined) {
      throw new Error('The connection was not made yet.');
    }
    return stream;
  };
  return { answer, body };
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

// Each wait in turn: no connection a millisecond before it ends, the next one as it ends.
async function expectWaits(calls: FetchCalls, delays: number[]): Promise<void> {
  for (const delay of delays) {
    const asked = calls.length;
    vi.advanceTimersByTime(delay - 1);
    await settle();
    expect(calls, `a connection before the wait of ${delay} ms ended`).toHaveLength(asked);

    vi.advanceTimersByTime(1);
    await settle();
    expect(calls, `no connection when the wait of ${delay} ms ended`).toHaveLength(asked + 1);
  }
}

function waits(log: string[]): string[] {
  return log.filter((entry) => entry.startsWith('waiting'));
}

function unreadableMessage(): Error {
  const error = new Error('the page failed');
  Object.defineProperty(error, 'message', {
    get: () => {
      throw new Error('the message is gone');
    },
  });
  return error;
}

// Any look at a revoked proxy throws, instanceof included.
function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  for (const follower of followers.splice(0)) {
    follower.stop();
  }
  vi.restoreAllMocks();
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
      'waiting ended 2',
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

describe('an event the page cannot read', () => {
  test('a stored one of a type the page does not know moves the position, asks for a resync, and is not delivered', async () => {
    const calls = connections(sent(STORED, UNKNOWN_STORED), stalled);
    const { log } = startFollowing();
    await settle();

    await retry();

    expect(log.slice(0, 6)).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'resync event_unread',
      'waiting ended 1',
    ]);
    expect(lastEventIds(calls)).toEqual([null, '9']);
  });

  test('a fleeting one of a type the page does not know asks for a resync', async () => {
    const calls = connections(sent(STORED, UNKNOWN_FLEETING), stalled);
    const { log } = startFollowing();
    await settle();

    await retry();

    expect(log.slice(3, 5)).toEqual(['event job.split 4', 'resync event_unread']);
    expect(lastEventIds(calls)).toEqual([null, '4']);
  });

  test('a payload its schema refuses is passed, and the connection goes on', async () => {
    const live = written();
    const calls = connections(live.answer, stalled);
    const { log } = startFollowing();
    await settle();

    live.body().send(`${PING}${STORED}${FAILED_WITHOUT_CODE}${STORED_6}`);
    await settle();

    expect(calls).toHaveLength(1);
    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'event job.split 4',
      'resync event_unread',
      'event job.split 6',
    ]);

    live.body().end();
    await settle();
    await retry();
    expect(lastEventIds(calls)).toEqual([null, '6']);
  });

  test('a throw of onResync for it is a handler break, past the event', async () => {
    const calls = connections(sent(UNKNOWN_STORED), stalled);
    const { log } = startFollowing({
      onResync: (reason) => {
        if (reason === 'event_unread') {
          throw new Error('the snapshot failed');
        }
      },
    });
    await settle();

    await retry();

    expect(log).toEqual([
      'connecting',
      'live',
      'resync connected',
      'resync event_unread',
      'waiting handler 1',
    ]);
    expect(lastEventIds(calls)).toEqual([null, '9']);
  });
});

describe('the retries', () => {
  test('connections that each send a ping and end double the wait up to the longest', async () => {
    const pings = Array.from({ length: 6 }, () => sent(PING));
    const calls = connections(...pings, stalled);
    const { log } = startFollowing();
    await settle();

    await expectWaits(calls, [500, 1_000, 2_000, 4_000, 8_000, 10_000]);

    expect(waits(log)).toEqual([
      'waiting ended 1',
      'waiting ended 2',
      'waiting ended 3',
      'waiting ended 4',
      'waiting ended 5',
      'waiting ended 6',
    ]);
  });

  test('a handler that throws at every connection doubles the wait', async () => {
    const calls = connections(sent(PING));
    const { log } = startFollowing({
      onResync: () => {
        throw new Error('the snapshot failed');
      },
    });
    await settle();

    await expectWaits(calls, [500, 1_000, 2_000, 4_000]);

    expect(waits(log)).toEqual([
      'waiting handler 1',
      'waiting handler 2',
      'waiting handler 3',
      'waiting handler 4',
      'waiting handler 5',
    ]);
  });

  test('a break a millisecond before the connection stayed live does not start the count over', async () => {
    const live = written();
    const calls = connections(unreachable, unreachable, unreachable, live.answer, stalled);
    const { log } = startFollowing();
    await settle();
    await expectWaits(calls, [500, 1_000, 2_000]);
    live.body().send(PING);
    await settle();

    vi.advanceTimersByTime(STEADY_MS - 1);
    live.body().fail(new TypeError('terminated'));
    await settle();

    expect(log.at(-1)).toBe('waiting broken 4');
    expect(vi.getTimerCount()).toBe(1);
    await expectWaits(calls, [4_000]);
  });

  test('a break once the connection stayed live starts the count over', async () => {
    const live = written();
    const calls = connections(unreachable, unreachable, unreachable, live.answer, stalled);
    const { log } = startFollowing();
    await settle();
    await expectWaits(calls, [500, 1_000, 2_000]);
    live.body().send(PING);
    await settle();

    vi.advanceTimersByTime(STEADY_MS);
    live.body().fail(new TypeError('terminated'));
    await settle();

    expect(log.at(-1)).toBe('waiting broken 1');
    await expectWaits(calls, [500]);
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

  test.each<{ name: string; thrown: () => unknown; detail: string }>([
    { name: 'an Error', thrown: () => new Error('the page failed'), detail: 'the page failed' },
    { name: 'a string', thrown: () => 'the page failed', detail: 'the page failed' },
    { name: 'null', thrown: () => null, detail: 'null' },
    { name: 'a symbol', thrown: () => Symbol('stale'), detail: 'Symbol(stale)' },
    { name: 'an object with no prototype', thrown: () => Object.create(null), detail: '' },
    { name: 'an Error whose message cannot be read', thrown: unreadableMessage, detail: '' },
    { name: 'a revoked proxy', thrown: revokedProxy, detail: '' },
  ])(
    'a throw of $name from onEvent is a handler break that is retried',
    async ({ thrown, detail }) => {
      const calls = connections(sent(STORED), stalled);
      const { states } = startFollowing({
        onEvent: () => {
          throw thrown();
        },
      });
      await settle();

      expect(states.at(-1)).toEqual({
        status: 'waiting',
        reason: { kind: 'handler', detail },
        attempt: 1,
      });
      await expectWaits(calls, [500]);
    },
  );

  test('a throw of onState is written to the console, and the stream goes on', async () => {
    const thrown = new Error('the view failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    connections(sent(STORED, FLEETING), stalled);
    const { log } = startFollowing({
      onState: (state) => {
        if (state.status === 'live') {
          throw thrown;
        }
      },
    });
    await settle();

    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0]).toContain(thrown);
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
