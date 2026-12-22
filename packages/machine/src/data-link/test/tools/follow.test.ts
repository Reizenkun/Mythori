import { getEventListeners } from 'node:events';
import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
} from '@mythori/shared/contract/machine-link.ts';
import type { MachineHello } from '@mythori/shared/types/machine-link.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { HELLO_DEADLINE_MS } from '../../clients/hello.ts';
import { followData, LONGEST_RETRY_MS, rest, STEADY_MS } from '../../tools/follow.ts';
import type { DataAddress, DataFollower, LinkState } from '../../types/data-link.ts';
import { fakeStream, stubFetch } from '../fake-data.ts';

const ADDRESS: DataAddress = { baseUrl: 'http://127.0.0.1:4100', token: 'marked-token-31ab' };
const HELLO: MachineHello = {
  programVersion: '0.4.0',
  system: 'windows-x64',
  contract: MACHINE_CONTRACT,
};

const PING = 'event: ping\ndata: 1796185571949\n\n';
const ENDED = 'data ended the event stream';
const REFUSED_LINK: LinkState = { status: 'refused', reason: 'machine_older' };
const LINKED: LinkState = { status: 'linked' };

type Answer = Parameters<typeof stubFetch>[0];
type FetchCalls = ReturnType<typeof stubFetch>;
type FakeStream = ReturnType<typeof fakeStream>;

const welcome: Answer = () => Response.json({ compatible: true });
const refusal: Answer = () => Response.json({ compatible: false, reason: 'machine_older' });
const stalled: Answer = () => Promise.withResolvers<Response>().promise;

function waiting(attempt: number, reason: string = ENDED): LinkState {
  return { status: 'waiting', reason, attempt };
}

// A macrotask runs after every promise reaction queued so far. setImmediate is not faked.
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

// A stream that sends these chunks and ends.
function sent(...chunks: string[]): Answer {
  return (call) => {
    const stream = fakeStream(call);
    for (const chunk of chunks) {
      stream.send(chunk);
    }
    stream.end();
    return stream.response;
  };
}

// A stream the test writes as it goes.
function written() {
  const streams: FakeStream[] = [];
  const answer: Answer = (call) => {
    const stream = fakeStream(call);
    streams.push(stream);
    return stream.response;
  };
  const body = (): FakeStream => {
    const [stream] = streams;
    if (stream === undefined) {
      throw new Error('data was not asked for its events yet.');
    }
    return stream;
  };
  return { answer, body };
}

// Each request takes the next answer of its own path; the last answer stands for every later one.
function dataAnswering(answers: { hello: Answer[]; events: Answer[] }): FetchCalls {
  const asked = { hello: 0, events: 0 };
  return stubFetch((call) => {
    const kind = call.url.endsWith(MACHINE_HELLO_PATH) ? 'hello' : 'events';
    const list = answers[kind];
    const answer = list[Math.min(asked[kind], list.length - 1)];
    asked[kind] += 1;
    if (answer === undefined) {
      throw new Error(`the test named no answer for ${kind}`);
    }
    return answer(call);
  });
}

function pathsOf(calls: FetchCalls): string[] {
  return calls.map((call) => new URL(call.url).pathname);
}

function hellosIn(calls: FetchCalls): number {
  return pathsOf(calls).filter((path) => path === MACHINE_HELLO_PATH).length;
}

// Every follower a test starts is stopped after it, so none asks into the next test.
const followers: DataFollower[] = [];

function startFollowing(onState: (state: LinkState) => void = () => {}, address = ADDRESS) {
  const states: LinkState[] = [];
  const follower = followData({
    address,
    hello: HELLO,
    onState: (state) => {
      states.push(state);
      // Handed on whole: a promise it gives is the follower's to deal with.
      return onState(state);
    },
  });
  followers.push(follower);
  return { follower, states };
}

// Follows data and stops it from inside onState at the first state of this status.
function stopAt(status: LinkState['status']): LinkState[] {
  const { follower, states } = startFollowing((state) => {
    if (state.status === status) {
      follower.stop();
    }
  });
  return states;
}

// Each rest in turn: no hello a millisecond before it ends, the next one as it ends.
async function expectRests(calls: FetchCalls, rests: number[]): Promise<void> {
  for (const ms of rests) {
    const said = hellosIn(calls);
    await pass(ms - 1);
    expect(hellosIn(calls), `a hello before the rest of ${ms} ms ended`).toBe(said);
    await pass(1);
    expect(hellosIn(calls), `no hello when the rest of ${ms} ms ended`).toBe(said + 1);
  }
}

// Nothing more is asked or told, however far the clock moves, and no timer is left to move it.
async function expectOver(calls: FetchCalls, states: LinkState[]): Promise<void> {
  const asked = calls.length;
  const told = states.length;
  await settle();
  expect(vi.getTimerCount()).toBe(0);
  await pass(10 * LONGEST_RETRY_MS);
  expect(calls).toHaveLength(asked);
  expect(states).toHaveLength(told);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});

afterEach(() => {
  for (const follower of followers.splice(0)) {
    follower.stop();
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('followData: the states', () => {
  test('none is told inside the call or before the first outcome', async () => {
    dataAnswering({ hello: [stalled], events: [stalled] });
    const { states } = startFollowing();
    expect(states).toEqual([]);
    await pass(HELLO_DEADLINE_MS - 1);
    expect(states).toEqual([]);
  });

  test('a token no request can carry is told after the call, not inside it', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [stalled] });
    const { states } = startFollowing(undefined, { ...ADDRESS, token: 'two\nlines' });
    expect(states).toEqual([]);
    await settle();
    expect(states).toEqual([waiting(1, 'the launch token is not a valid header value')]);
    expect(calls).toHaveLength(0);
  });

  test('linked is told at the first event, not at the hello, and once for a connection', async () => {
    const live = written();
    const calls = dataAnswering({ hello: [welcome], events: [live.answer] });
    const { states } = startFollowing();
    await settle();
    expect(pathsOf(calls)).toEqual([MACHINE_HELLO_PATH, MACHINE_EVENTS_PATH]);
    expect(states).toEqual([]);

    live.body().send(PING);
    await settle();
    expect(states).toEqual([LINKED]);

    live.body().send(PING + PING);
    live.body().send(PING);
    await settle();
    expect(states).toEqual([LINKED]);
  });

  test('every connection that hears an event is linked anew', async () => {
    dataAnswering({ hello: [welcome], events: [sent(PING), sent(PING, PING), stalled] });
    const { states } = startFollowing();
    await settle();
    await pass(500);
    expect(states).toEqual([LINKED, waiting(1), LINKED, waiting(2)]);
  });

  test('a break before the first event tells waiting and no linked', async () => {
    dataAnswering({ hello: [welcome], events: [sent()] });
    const { states } = startFollowing();
    await settle();
    expect(states).toEqual([waiting(1)]);
  });

  test("a break tells the client's own text", async () => {
    const live = written();
    dataAnswering({ hello: [welcome], events: [live.answer] });
    const { states } = startFollowing();
    await settle();
    live.body().send(PING);
    await settle();
    live.body().fail(new TypeError('terminated'));
    await settle();
    expect(states).toEqual([LINKED, waiting(1, 'the event stream broke: terminated')]);
  });

  test("hello's own time limit is a break, not a stop", async () => {
    const calls = dataAnswering({ hello: [stalled], events: [stalled] });
    const { states } = startFollowing();
    await pass(HELLO_DEADLINE_MS);
    expect(states).toEqual([waiting(1, 'data did not answer hello in 10 s')]);
    await expectRests(calls, [500]);
  });

  test('a refusal is told once, and data is not asked again', async () => {
    const calls = dataAnswering({ hello: [refusal], events: [stalled] });
    const { states } = startFollowing();
    await settle();
    expect(states).toEqual([REFUSED_LINK]);
    await expectOver(calls, states);
    expect(pathsOf(calls)).toEqual([MACHINE_HELLO_PATH]);
  });

  test('a refusal after a break ends the following too', async () => {
    const calls = dataAnswering({ hello: [welcome, refusal], events: [sent(PING)] });
    const { states } = startFollowing();
    await settle();
    await pass(500);
    expect(states).toEqual([LINKED, waiting(1), REFUSED_LINK]);
    await expectOver(calls, states);
  });
});

describe('followData: the rests', () => {
  test('the first lasts 500 ms, and each break doubles it up to 10 s', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent(PING)] });
    const { states } = startFollowing();
    await settle();
    await expectRests(calls, [500, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000]);
    expect(states.filter((state) => state.status === 'waiting')).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => waiting(attempt)),
    );
  });

  // The hello and the link last over STEADY_MS together, the link alone does not.
  test('the time a hello takes does not count as a link that held', async () => {
    const slowWelcome: Answer = () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve(Response.json({ compatible: true }));
        }, 5_000);
      });
    const live = written();
    const calls = dataAnswering({
      hello: [welcome, welcome, slowWelcome, welcome],
      events: [sent(), sent(), live.answer, stalled],
    });
    const { states } = startFollowing();
    await settle();
    await expectRests(calls, [500, 1_000]);
    await pass(5_000);
    live.body().send(PING);
    await settle();
    await pass(6_000);
    live.body().end();
    await settle();
    expect(states).toEqual([waiting(1), waiting(2), LINKED, waiting(3)]);
    await expectRests(calls, [2_000]);
  });

  test.each([
    { name: 'a millisecond short of 10 s', heldMs: STEADY_MS - 1, attempt: 3, restMs: 2_000 },
    { name: '10 s', heldMs: STEADY_MS, attempt: 1, restMs: 500 },
  ])('after a link of $name the next break is number $attempt', async (row) => {
    const live = written();
    const calls = dataAnswering({
      hello: [welcome],
      events: [sent(), sent(), live.answer, stalled],
    });
    const { states } = startFollowing();
    await settle();
    await expectRests(calls, [500, 1_000]);
    live.body().send(PING);
    await settle();
    await pass(row.heldMs);
    live.body().end();
    await settle();
    expect(states).toEqual([waiting(1), waiting(2), LINKED, waiting(row.attempt)]);
    await expectRests(calls, [row.restMs]);
  });
});

describe('followData: the stop', () => {
  test('while resting leaves no timer and asks nothing more', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent()] });
    const { follower, states } = startFollowing();
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    follower.stop();
    expect(vi.getTimerCount()).toBe(0);
    await expectOver(calls, states);
    expect(states).toEqual([waiting(1)]);
  });

  test("during hello closes hello's request and tells nothing", async () => {
    const calls = dataAnswering({ hello: [stalled], events: [stalled] });
    const { follower, states } = startFollowing();
    await settle();
    follower.stop();
    expect(calls[0]?.signal.aborted).toBe(true);
    await expectOver(calls, states);
    expect(states).toEqual([]);
  });

  test('during the stream closes its request and tells nothing', async () => {
    const live = written();
    const calls = dataAnswering({ hello: [welcome], events: [live.answer] });
    const { follower, states } = startFollowing();
    await settle();
    live.body().send(PING);
    await settle();
    follower.stop();
    expect(calls[1]?.signal.aborted).toBe(true);
    await expectOver(calls, states);
    expect(states).toEqual([LINKED]);
  });

  test.each([
    { name: 'a welcome', answer: { compatible: true } },
    { name: 'a refusal', answer: { compatible: false, reason: 'machine_older' } },
  ])('as $name has just been read tells nothing and asks nothing', async ({ answer }) => {
    const calls = dataAnswering({
      hello: [
        () => {
          const response = Response.json(answer);
          vi.spyOn(response, 'text').mockImplementation(async () => {
            follower.stop();
            return JSON.stringify(answer);
          });
          return response;
        },
      ],
      events: [stalled],
    });
    const { follower, states } = startFollowing();
    await expectOver(calls, states);
    expect(states).toEqual([]);
    expect(pathsOf(calls)).toEqual([MACHINE_HELLO_PATH]);
  });

  test('a second one does nothing', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent()] });
    const { follower, states } = startFollowing();
    await settle();
    follower.stop();
    follower.stop();
    await expectOver(calls, states);
    expect(states).toEqual([waiting(1)]);
  });

  // The second event came in the same chunk, so it is there to be read when the stop comes.
  test('inside onState for linked, with a second event already here, ends it', async () => {
    const calls = dataAnswering({
      hello: [welcome],
      events: [
        (call) => {
          const stream = fakeStream(call);
          stream.send(PING + PING);
          return stream.response;
        },
      ],
    });
    const states = stopAt('linked');
    await settle();
    await expectOver(calls, states);
    expect(states).toEqual([LINKED]);
    expect(calls[1]?.signal.aborted).toBe(true);
  });

  test('inside onState for waiting starts no rest', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent()] });
    const states = stopAt('waiting');
    await settle();
    await expectOver(calls, states);
    expect(states).toEqual([waiting(1)]);
  });

  test('inside onState for refused tells nothing more', async () => {
    const calls = dataAnswering({ hello: [refusal], events: [stalled] });
    const states = stopAt('refused');
    await settle();
    await expectOver(calls, states);
    expect(states).toEqual([REFUSED_LINK]);
  });
});

describe('followData: an onState that throws', () => {
  function throwAt(status: LinkState['status']): LinkState[] {
    const { states } = startFollowing((state) => {
      if (state.status === status) {
        throw new Error('the state was not taken');
      }
    });
    return states;
  }

  test('for linked keeps the connection, and the next break is told', async () => {
    const live = written();
    const calls = dataAnswering({ hello: [welcome], events: [live.answer] });
    const states = throwAt('linked');
    await settle();
    live.body().send(PING);
    await settle();
    expect(states).toEqual([LINKED]);
    expect(calls[1]?.signal.aborted).toBe(false);
    live.body().end();
    await settle();
    expect(states).toEqual([LINKED, waiting(1)]);
  });

  test('for waiting still tries again', async () => {
    dataAnswering({ hello: [welcome], events: [sent(), sent(PING)] });
    const states = throwAt('waiting');
    await settle();
    await pass(500);
    expect(states).toEqual([waiting(1), LINKED, waiting(2)]);
  });

  test('for refused changes nothing: it is told once and data is not asked again', async () => {
    const calls = dataAnswering({ hello: [refusal], events: [stalled] });
    const states = throwAt('refused');
    await settle();
    await expectOver(calls, states);
    expect(states).toEqual([REFUSED_LINK]);
  });
});

describe('followData: an onState that rejects', () => {
  function rejectAt(status: LinkState['status']): LinkState[] {
    const { states } = startFollowing(async (state) => {
      if (state.status === status) {
        throw new Error('the state was not taken');
      }
    });
    return states;
  }

  // The rejections nothing handled during the work and one turn of the event loop after it.
  async function unhandledDuring(work: () => Promise<void>): Promise<unknown[]> {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      await work();
      await settle();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    return unhandled;
  }

  test.each(['linked', 'waiting'] as const)(
    'for %s leaves no unhandled rejection, and the next states still come',
    async (status) => {
      dataAnswering({ hello: [welcome], events: [sent(PING)] });
      const unhandled = await unhandledDuring(async () => {
        const states = rejectAt(status);
        await settle();
        await pass(500);
        expect(states).toEqual([LINKED, waiting(1), LINKED, waiting(2)]);
      });
      expect(unhandled).toEqual([]);
    },
  );

  test('for refused leaves no unhandled rejection, and data is not asked again', async () => {
    const calls = dataAnswering({ hello: [refusal], events: [stalled] });
    const unhandled = await unhandledDuring(async () => {
      const states = rejectAt('refused');
      await settle();
      await expectOver(calls, states);
      expect(states).toEqual([REFUSED_LINK]);
    });
    expect(unhandled).toEqual([]);
  });
});

describe('rest', () => {
  test('leaves its listener on the signal only for as long as it lasts', async () => {
    const { signal } = new AbortController();
    for (let ended = 0; ended < 4; ended += 1) {
      const resting = rest(500, signal);
      await vi.advanceTimersByTimeAsync(500);
      await resting;
    }
    const fifth = rest(500, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    await fifth;
  });
});

describe('followData: the token', () => {
  test('a failure whose text holds it is told without that text', async () => {
    dataAnswering({
      hello: [
        () => {
          const cause = new Error(`header value "${ADDRESS.token}" is refused`);
          throw new TypeError('fetch failed', { cause });
        },
      ],
      events: [stalled],
    });
    const { states } = startFollowing();
    await settle();
    expect(states).toEqual([waiting(1, 'a failure whose text holds the launch token')]);
  });

  test('every request carries it to the named address alone and follows no redirect', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent(PING)] });
    startFollowing();
    await settle();
    await pass(500);
    expect(pathsOf(calls)).toEqual([
      MACHINE_HELLO_PATH,
      MACHINE_EVENTS_PATH,
      MACHINE_HELLO_PATH,
      MACHINE_EVENTS_PATH,
    ]);
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe(ADDRESS.baseUrl);
      expect(call.headers.get('x-launch-token')).toBe(ADDRESS.token);
      expect(call.redirect).toBe('error');
    }
  });

  test('a caller that changes its setup after the call changes no later request or state', async () => {
    const calls = dataAnswering({ hello: [welcome], events: [sent(PING)] });
    const states: LinkState[] = [];
    const setup = {
      address: { ...ADDRESS },
      hello: { ...HELLO },
      onState: (state: LinkState): void => {
        states.push(state);
      },
    };
    followers.push(followData(setup));
    setup.address.baseUrl = 'http://127.0.0.1:4200';
    setup.address.token = 'another-token';
    setup.hello.programVersion = '9.9.9';
    setup.onState = () => {};
    await settle();
    await pass(500);
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe(ADDRESS.baseUrl);
      expect(call.headers.get('x-launch-token')).toBe(ADDRESS.token);
    }
    expect(JSON.parse(calls[2]?.body ?? '')).toEqual(HELLO);
    expect(states).toEqual([LINKED, waiting(1), LINKED, waiting(2)]);
  });
});
